// supabase/functions/stripe-webhook/index.ts
import { computeCommissionCentimes, computeCommissionBreakdown } from "../_shared/commission.ts";
import {
  rest,
  inviteExpiry,
  sendCabinetInvite,
  stopOwnRenewals,
  stripeGet,
  sendBrevo,
  cabinetContext,
  cabinetWelcomeEmail,
  cabinetPatronEmail,
} from "../_shared/cabinet.ts";

function formatBracketLabel(fromCentimes: number, toCentimes: number | null, rate: number): string {
  const from = (fromCentimes / 100).toLocaleString("fr-CH");
  const pct = Math.round(rate * 100);
  return toCentimes === null
    ? `au-delà de ${from} CHF (${pct}%)`
    : `${from} → ${(toCentimes / 100).toLocaleString("fr-CH")} CHF (${pct}%)`;
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, stripe-signature",
};

// Verifie que la requete vient bien de Stripe, en recalculant la signature
// attendue a partir du corps brut et du secret partage, puis en comparant
// au contenu de l'en-tete Stripe-Signature. Sans ca, n'importe qui pourrait
// appeler cet endpoint avec un faux evenement "paiement reussi".
async function verifyStripeSignature(
  payload: string,
  sigHeader: string,
  secret: string
): Promise<boolean> {
  const parts = sigHeader.split(",").reduce(
    (acc, part) => {
      const [key, value] = part.split("=");
      if (key === "t") acc.timestamp = value;
      if (key === "v1") acc.signatures.push(value);
      return acc;
    },
    { timestamp: "", signatures: [] as string[] }
  );

  if (!parts.timestamp || parts.signatures.length === 0) return false;

  const signedPayload = `${parts.timestamp}.${payload}`;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signatureBuffer = await crypto.subtle.sign("HMAC", key, encoder.encode(signedPayload));
  const expectedSignature = Array.from(new Uint8Array(signatureBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return parts.signatures.includes(expectedSignature);
}

// supabase/functions/stripe-webhook/index.ts
// Remplace uniquement la fonction sendBrevoEmail par cette version avec logs
async function sendBrevoEmail(
  to: string,
  subject: string,
  htmlContent: string,
  brevoKey: string | undefined,
) {
  if (!brevoKey) {
    console.error("BREVO_API_KEY manquante, email non envoyé");
    return;
  }
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": brevoKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      sender: { name: "SwissBroker Pro", email: "noreply@swissbrokerpro.ch" },
      to: [{ email: to }],
      subject,
      htmlContent,
    }),
  });
  // On log systématiquement la réponse de Brevo pour voir si elle refuse la requête
  const resBody = await res.text();
  console.log(`Brevo status: ${res.status}, réponse: ${resBody}`);
}

// Insère une notification cloche pour un courtier via l'API REST Supabase
async function createNotification(
  supabaseUrl: string,
  supabaseKey: string,
  brokerId: string,
  type: string,
  title: string,
  body: string,
  link: string
) {
  await fetch(`${supabaseUrl}/rest/v1/notifications`, {
    method: "POST",
    headers: {
      "apikey": supabaseKey,
      "Authorization": `Bearer ${supabaseKey}`,
      "Content-Type": "application/json",
      "Prefer": "return=minimal",
    },
    body: JSON.stringify({ broker_id: brokerId, type, title, body, link }),
  });
}

export type Env = {
  stripeKey: string;
  supabaseUrl: string;
  supabaseKey: string;
  webhookSecret: string;
  brevoKey?: string;
  siteUrl?: string;
};

export async function handleStripeWebhookRequest(req: Request, env: Env): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  try {
    const { stripeKey, supabaseUrl, supabaseKey, webhookSecret, brevoKey } = env;
    const siteUrl = env.siteUrl ?? "https://swissbrokerpro.ch";
    if (!stripeKey || !supabaseUrl || !supabaseKey || !webhookSecret) {
      throw new Error("Variables d'environnement manquantes");
    }

    // Le corps brut doit etre lu AVANT d'etre parse en JSON, la signature
    // porte sur le texte exact recu, pas sur une reserialisation.
    const body = await req.text();
    const signature = req.headers.get("stripe-signature");

    if (!signature) {
      console.error("Requete rejetee : en-tete stripe-signature absent");
      return new Response(JSON.stringify({ error: "Signature manquante" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const isValid = await verifyStripeSignature(body, signature, webhookSecret);
    if (!isValid) {
      console.error("Requete rejetee : signature invalide, evenement non authentique");
      return new Response(JSON.stringify({ error: "Signature invalide" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const event = JSON.parse(body);

    // Journalise chaque changement de plan dans plan_events, avec sa raison,
    // pour que le panel admin puisse voir les échecs de paiement et
    // résiliations récents (aujourd'hui invisibles : le webhook changeait
    // juste profiles.plan sans laisser aucune trace).
    const updatePlan = async (
      email: string,
      plan: string,
      reason: "checkout_completed" | "subscription_deleted" | "payment_failed",
    ) => {
      const profileRes = await fetch(
        `${supabaseUrl}/rest/v1/profiles?email=eq.${encodeURIComponent(email)}&select=id,plan,cabinet_payer`,
        { headers: { "apikey": supabaseKey, "Authorization": `Bearer ${supabaseKey}` } },
      );
      const profiles = await profileRes.json();
      const profile = profiles[0];
      if (!profile) return;
      // Un compte interne (fondatrice, associé) ne doit jamais être
      // rétrogradé par un événement Stripe, même si son email correspond
      // par coïncidence (ou héritage d'un ancien test) à un customer Stripe
      // réel — cas réel constaté le 09.09.2026 : un test self-serve avec
      // l'email de la fondatrice a fait passer son compte de 'internal' à
      // 'pro' puis 'starter' via ce webhook, sans action volontaire (voir
      // plan_events, evt_1UDqnkRzqfEoHxSufubDPQS0 / evt_1UDrR2RzqfEoHxSunTpWjXI8).
      // Même garde que pour 'internal' : un compte démo (commercial
      // @swissbrokerpro.ch) ne doit jamais être rétrogradé par un
      // événement Stripe, pour les mêmes raisons (voir incident du
      // 09.09.2026 cité ci-dessus).
      if (profile.plan === "internal" || profile.plan === "demo") return;
      // Collaborateur dont la cotisation est payée par son cabinet : la fin
      // (ou l'échec) de son ANCIEN abonnement personnel ne coupe pas son
      // accès, couvert par le siège du cabinet (traité à part, plus bas).
      if (reason !== "checkout_completed" && profile.cabinet_payer === "cabinet") return;

      await fetch(
        `${supabaseUrl}/rest/v1/profiles?email=eq.${encodeURIComponent(email)}`,
        {
          method: "PATCH",
          headers: {
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`,
            "Content-Type": "application/json",
            "Prefer": "return=minimal",
          },
          body: JSON.stringify({ plan }),
        }
      );

      if (profile.plan !== plan) {
        await fetch(`${supabaseUrl}/rest/v1/plan_events`, {
          method: "POST",
          headers: {
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`,
            "Content-Type": "application/json",
            "Prefer": "return=minimal",
          },
          body: JSON.stringify({
            broker_id: profile.id,
            previous_plan: profile.plan,
            new_plan: plan,
            reason,
            stripe_event_id: event.id ?? null,
          }),
        });
      }
    };

    const svc = { supabaseUrl, supabaseKey };

    // ── Sièges payés par un cabinet (metadata kind=cabinet_seat) ──
    // Le client Stripe de ces abonnements porte l'e-mail du PATRON : ils ne
    // doivent jamais passer par updatePlan(email), qui toucherait son compte.
    const endSeat = async (subscriptionId: string, reason: "subscription_deleted" | "payment_failed") => {
      const r = await rest<Array<{ id: string; plan: string }>>(
        svc,
        `profiles?cabinet_seat_subscription_id=eq.${encodeURIComponent(subscriptionId)}&select=id,plan`,
      );
      for (const m of r.data ?? []) {
        if (m.plan === "internal" || m.plan === "demo") continue;
        await rest(svc, `profiles?id=eq.${m.id}`, {
          method: "PATCH",
          prefer: "return=minimal",
          body:
            reason === "subscription_deleted"
              ? { plan: "expired", cabinet_payer: "self", cabinet_seat_subscription_id: null }
              : { plan: "expired" },
        });
        if (m.plan !== "expired") {
          await rest(svc, "plan_events", {
            method: "POST",
            prefer: "return=minimal",
            body: { broker_id: m.id, previous_plan: m.plan, new_plan: "expired", reason: "cabinet_seat_ended", stripe_event_id: event.id ?? null },
          });
        }
        await createNotification(
          supabaseUrl, supabaseKey, m.id, "cabinet_seat_ended",
          "Cotisation à renouveler",
          "Votre cotisation n'est plus prise en charge par votre cabinet. Réglez-la depuis votre compte pour retrouver l'accès.",
          "/account?tab=abonnement",
        );
      }
      if (reason === "subscription_deleted") {
        // Siège payé pour une invitation jamais acceptée.
        await rest(svc, `cabinet_invites?stripe_subscription_item_id=eq.${encodeURIComponent(subscriptionId)}&status=in.(pending,awaiting_payment)`, {
          method: "PATCH",
          prefer: "return=minimal",
          body: { status: "revoked" },
        });
      }
    };

    const isSeat = (meta: Record<string, string> | undefined | null) => meta?.kind === "cabinet_seat";

    if (event.type === "checkout.session.completed" && isSeat(event.data.object?.metadata)) {
      const session = event.data.object;
      const meta = session.metadata as Record<string, string>;
      const subscriptionId = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
      if (meta.cabinet_invite_id) {
        // Siège payé : l'invitation devient valable et part au collaborateur.
        const r = await rest<Array<{ cabinet_root_id: string; email: string; first_name: string | null; payer: "cabinet" | "self"; token: string }>>(
          svc,
          `cabinet_invites?id=eq.${encodeURIComponent(meta.cabinet_invite_id)}&status=eq.awaiting_payment`,
          {
            method: "PATCH",
            prefer: "return=representation",
            body: { status: "pending", stripe_subscription_item_id: subscriptionId ?? null, expires_at: inviteExpiry() },
          },
        );
        const invite = r.data?.[0];
        if (invite) await sendCabinetInvite(svc, brevoKey, siteUrl, invite);
      } else if (meta.cabinet_member_id) {
        // Le cabinet reprend la cotisation d'un collaborateur déjà membre.
        const r = await rest<Array<{ id: string; email: string | null; plan: string; cabinet_root_id: string | null }>>(
          svc,
          `profiles?id=eq.${encodeURIComponent(meta.cabinet_member_id)}&select=id,email,plan,cabinet_root_id`,
        );
        const m = r.data?.[0];
        if (m && m.cabinet_root_id === meta.cabinet_root_id) {
          const nextPlan = m.plan === "internal" || m.plan === "demo" ? m.plan : "active";
          await rest(svc, `profiles?id=eq.${m.id}`, {
            method: "PATCH",
            prefer: "return=minimal",
            body: { cabinet_payer: "cabinet", cabinet_seat_subscription_id: subscriptionId ?? null, plan: nextPlan },
          });
          if (m.email) await stopOwnRenewals(stripeKey, m.email);
        }
      }
      return new Response(JSON.stringify({ received: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (event.type === "customer.subscription.deleted" && isSeat(event.data.object?.metadata)) {
      await endSeat(event.data.object.id, "subscription_deleted");
      return new Response(JSON.stringify({ received: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (event.type === "invoice.payment_failed") {
      const inv = event.data.object;
      const subId = typeof inv.subscription === "string" ? inv.subscription : inv.parent?.subscription_details?.subscription;
      let subMeta = inv.subscription_details?.metadata ?? inv.parent?.subscription_details?.metadata;
      if (!subMeta && subId) {
        const sub = await stripeGet(stripeKey, `subscriptions/${subId}`);
        subMeta = sub.data?.metadata;
      }
      if (subId && isSeat(subMeta)) {
        await endSeat(subId, "payment_failed");
        return new Response(JSON.stringify({ received: true }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    if (event.type === "checkout.session.completed") {
      const session = event.data.object;
      const email = session.customer_details?.email ?? session.customer_email;
      const brokerId = session.metadata?.broker_id;
      const clientId = session.metadata?.client_id;

      // ── Paiement RDV courtier (Payment Link) ──
      if (session.mode === "payment") {
        const amountTotal = session.amount_total ?? 0;
        const amountChf = amountTotal / 100;
        const paymentIntentId = session.payment_intent;
        // Identifiant de LA facture précise, posé dans les metadata du
        // Payment Link par stripe-rdv-invoice. Sans lui, impossible de
        // savoir laquelle vient d'être payée : avant ce correctif, la
        // requête ci-dessous mettait à jour TOUTES les factures "pending"
        // de ce courtier à la fois (un client qui payait débloquait les
        // PDF des AUTRES clients du même courtier). On ne met donc plus à
        // jour que par id, jamais par un filtre broker_id+status large.
        const invoiceId = session.metadata?.invoice_id;

        if (!invoiceId) {
          console.error(
            "checkout.session.completed (RDV) sans invoice_id en metadata : facture introuvable, rien mis à jour.",
            session.id,
          );
          return new Response(JSON.stringify({ received: true }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Mettre à jour UNIQUEMENT cette facture. "return=representation"
        // pour récupérer commission_centimes dans la même requête : c'est
        // la commission figée par stripe-rdv-invoice au moment où elle a
        // été annoncée au courtier, à utiliser ici plutôt que la
        // recalculer (qui donnerait un chiffre différent si le barème a
        // changé entre-temps).
        const patchRes = await fetch(`${supabaseUrl}/rest/v1/rdv_invoices?id=eq.${invoiceId}`, {
          method: "PATCH",
          headers: {
            apikey: supabaseKey,
            Authorization: `Bearer ${supabaseKey}`,
            "Content-Type": "application/json",
            Prefer: "return=representation",
          },
          body: JSON.stringify({
            status: "paid",
            pdf_unlocked: true,
            stripe_payment_intent_id: paymentIntentId,
          }),
        });
        const patchedInvoices = patchRes.ok ? await patchRes.json() : [];
        const frozenCommissionCentimes: number | null =
          patchedInvoices[0]?.commission_centimes ?? null;
        // Facture d'un collaborateur : l'argent est versé au cabinet (patron).
        const cabinetRootId: string | null = patchedInvoices[0]?.cabinet_root_id ?? null;
        const paidToCabinet = !!cabinetRootId && cabinetRootId !== brokerId;
        const commissionCentimes =
          frozenCommissionCentimes ?? computeCommissionCentimes(amountTotal);
        const commission = commissionCentimes / 100;
        const brokerReceives = (amountTotal - commissionCentimes) / 100;

        // Récupérer l'email du courtier
        const brokerRes = await fetch(
          `${supabaseUrl}/rest/v1/profiles?id=eq.${brokerId}&select=email,first_name`,
          { headers: { "apikey": supabaseKey, "Authorization": `Bearer ${supabaseKey}` } }
        );
        const brokers = await brokerRes.json();
        const broker = brokers[0];

        // Récupérer le nom du client pour personnaliser la notification
        let clientName = "un client";
        if (clientId) {
          const clientRes = await fetch(
            `${supabaseUrl}/rest/v1/clients?id=eq.${clientId}&select=first_name,last_name`,
            { headers: { "apikey": supabaseKey, "Authorization": `Bearer ${supabaseKey}` } }
          );
          const clientsData = await clientRes.json();
          const client = clientsData[0];
          if (client) clientName = `${client.first_name ?? ""} ${client.last_name ?? ""}`.trim();
        }

        // Créer la notification cloche, en plus de l'email déjà existant
        if (clientId) {
          await createNotification(
            supabaseUrl,
            supabaseKey,
            brokerId,
            "payment_received",
            `Paiement reçu — ${amountChf.toFixed(2)} CHF`,
            paidToCabinet
              ? `${clientName} a réglé sa consultation. ${brokerReceives.toFixed(2)} CHF sont versés sur le compte du cabinet.`
              : `${clientName} a réglé sa consultation. Vous recevrez ${brokerReceives.toFixed(2)} CHF.`,
            `/clients/${clientId}`
          );
        }
        if (paidToCabinet) {
          await createNotification(
            supabaseUrl,
            supabaseKey,
            cabinetRootId!,
            "payment_received",
            `Paiement reçu — ${amountChf.toFixed(2)} CHF`,
            `${clientName} a réglé sa consultation avec ${broker?.first_name ?? "un collaborateur"}. ${brokerReceives.toFixed(2)} CHF seront versés sur le compte du cabinet.`,
            "/cabinet",
          );
        }

        if (broker?.email) {
          await sendBrevoEmail(
            broker.email,
            `Paiement reçu — ${amountChf.toFixed(2)} CHF`,
            `
            <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 24px;">
              <h2 style="color: #0f766e;">Paiement reçu 💶</h2>
              <p>Bonjour ${broker.first_name ?? ""},</p>
              <p>${clientName} vient de régler sa consultation.</p>
              <table style="width:100%; border-collapse:collapse; margin: 16px 0;">
                <tr style="background:#f0fdf4;">
                  <td style="padding:8px 12px; font-weight:bold;">Montant total</td>
                  <td style="padding:8px 12px;">${amountChf.toFixed(2)} CHF</td>
                </tr>
                ${computeCommissionBreakdown(amountTotal)
                  .filter((b) => b.portionCentimes > 0)
                  .map(
                    (b) => `
                <tr>
                  <td style="padding:8px 12px;">Commission SwissBroker Pro — ${formatBracketLabel(b.fromCentimes, b.toCentimes, b.rate)}</td>
                  <td style="padding:8px 12px;">- ${(b.commissionCentimes / 100).toFixed(2)} CHF</td>
                </tr>`,
                  )
                  .join("")}
                <tr style="background:#eef2ff;">
                  <td style="padding:8px 12px; font-weight:bold;">Total commission</td>
                  <td style="padding:8px 12px; font-weight:bold;">- ${commission.toFixed(2)} CHF</td>
                </tr>
                <tr style="background:#f0fdf4;">
                  <td style="padding:8px 12px; font-weight:bold;">${paidToCabinet ? "Versé au cabinet" : "Vous recevrez"}</td>
                  <td style="padding:8px 12px; font-weight:bold; color:#0f766e;">${brokerReceives.toFixed(2)} CHF</td>
                </tr>
              </table>
              <p>Le PDF de synthèse du rendez-vous est désormais débloqué dans la fiche de votre client.</p>
              <p style="color:#999; font-size:12px;">SwissBroker Pro — Piliarys</p>
            </div>
            `,
            brevoKey,
          );
        }
      } else {
        // ── Cotisation annuelle SwissBroker Pro ──
        // Un seul produit, un seul plan accordé : plus de sélection de
        // plan ni de rattachement cabinet (voir Phase 5, le cabinet
        // disparaît). updatePlan() applique déjà les gardes internal/demo.
        if (email) {
          await updatePlan(email, "active", "checkout_completed");
          // Collaborateur d'un cabinet qui paie lui-même : son accès vient de
          // s'ouvrir. Bienvenue à lui, e-mail et notification au patron.
          const r = await rest<Array<{ id: string; email: string | null; first_name: string | null; last_name: string | null; cabinet_role: string | null; cabinet_root_id: string | null; cabinet_payer: string | null }>>(
            svc,
            `profiles?email=eq.${encodeURIComponent(email)}&select=id,email,first_name,last_name,cabinet_role,cabinet_root_id,cabinet_payer`,
          );
          const m = Array.isArray(r.data) ? r.data[0] : null;
          if (m && m.cabinet_role === "courtier" && m.cabinet_root_id && m.cabinet_payer === "self") {
            const ctx = await cabinetContext(svc, m.cabinet_root_id);
            const name = `${m.first_name ?? ""} ${m.last_name ?? ""}`.trim() || email;
            const welcome = cabinetWelcomeEmail({ firstName: m.first_name ?? "", cabinetName: ctx.cabinetName, mode: "self", siteUrl });
            await sendBrevo(brevoKey, m.email ?? email, welcome.subject, welcome.html);
            await createNotification(supabaseUrl, supabaseKey, m.cabinet_root_id, "team_member_joined", "Cotisation réglée", `${name} a réglé sa cotisation : son accès est actif.`, "/cabinet");
            if (ctx.patronEmail) {
              const toPatron = cabinetPatronEmail({ patronFirstName: ctx.patronFirstName, memberName: name, cabinetName: ctx.cabinetName, event: "paid", siteUrl });
              await sendBrevo(brevoKey, ctx.patronEmail, toPatron.subject, toPatron.html);
            }
          }
        }
      }
    }

    if (event.type === "customer.subscription.deleted") {
      const subscription = event.data.object;
      const customerRes = await fetch(
        `https://api.stripe.com/v1/customers/${subscription.customer}`,
        { headers: { "Authorization": `Bearer ${stripeKey}` } }
      );
      const customer = await customerRes.json();
      if (customer.email) {
        await updatePlan(customer.email, "expired", "subscription_deleted");
      }
    }

    if (event.type === "invoice.payment_failed") {
      const invoice = event.data.object;
      const customerRes = await fetch(
        `https://api.stripe.com/v1/customers/${invoice.customer}`,
        { headers: { "Authorization": `Bearer ${stripeKey}` } }
      );
      const customer = await customerRes.json();
      if (customer.email) await updatePlan(customer.email, "expired", "payment_failed");
    }

    if (event.type === "payment_intent.succeeded") {
      const pi = event.data.object;
      // Filet de sécurité redondant avec checkout.session.completed : si ce
      // dernier est pour une raison quelconque manqué, ce PaymentIntent
      // porte les mêmes metadata (posées par stripe-rdv-invoice) et permet
      // de débloquer la bonne facture quand même. Par invoice_id, jamais
      // par stripe_payment_intent_id=eq.${pi.id} : la facture n'a aucun
      // PaymentIntent connu avant le paiement réel (plus de PaymentIntent
      // orphelin créé à l'avance), donc ce filtre ne matchait plus rien.
      const invoiceId = pi.metadata?.invoice_id;
      if (invoiceId) {
        await fetch(`${supabaseUrl}/rest/v1/rdv_invoices?id=eq.${invoiceId}`, {
          method: "PATCH",
          headers: {
            apikey: supabaseKey,
            Authorization: `Bearer ${supabaseKey}`,
            "Content-Type": "application/json",
            Prefer: "return=minimal",
          },
          body: JSON.stringify({
            status: "paid",
            pdf_unlocked: true,
            stripe_payment_intent_id: pi.id,
          }),
        });
      }
    }

    return new Response(JSON.stringify({ received: true }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}

// `Deno` n'existe pas sous Node/Vitest : ce garde-fou permet d'importer ce
// fichier depuis les tests sans jamais tenter de demarrer un vrai serveur
// Deno en dehors du runtime Edge Functions.
declare const Deno:
  | {
      serve: (h: (req: Request) => Response | Promise<Response>) => void;
      env: { get(k: string): string | undefined };
    }
  | undefined;
if (typeof Deno !== "undefined") {
  Deno.serve((req) =>
    handleStripeWebhookRequest(req, {
      stripeKey: Deno.env.get("STRIPE_SECRET_KEY") ?? "",
      supabaseUrl: Deno.env.get("SUPABASE_URL") ?? "",
      supabaseKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
      webhookSecret: Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "",
      brevoKey: Deno.env.get("BREVO_API_KEY"),
      siteUrl: Deno.env.get("SITE_URL") ?? "https://swissbrokerpro.ch",
    }),
  );
}
