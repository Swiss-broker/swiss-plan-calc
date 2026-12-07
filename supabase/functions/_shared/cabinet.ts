// Outils partagés du système cabinet (fonction « cabinet » et stripe-webhook).
// Aucun accès au navigateur : uniquement la clé de service, côté serveur.

export type Svc = { supabaseUrl: string; supabaseKey: string };

export function svcHeaders(svc: Svc, extra: Record<string, string> = {}) {
  return {
    apikey: svc.supabaseKey,
    Authorization: `Bearer ${svc.supabaseKey}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

/** Requête PostgREST avec la clé de service ; renvoie le JSON (ou null). */
export async function rest<T = unknown>(
  svc: Svc,
  path: string,
  init: { method?: string; body?: unknown; prefer?: string } = {},
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const res = await fetch(`${svc.supabaseUrl}/rest/v1/${path}`, {
    method: init.method ?? "GET",
    headers: svcHeaders(svc, init.prefer ? { Prefer: init.prefer } : {}),
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let data: T | null = null;
  try {
    data = text ? (JSON.parse(text) as T) : null;
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const INVITE_VALIDITY_DAYS = 14;

export function newToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function inviteExpiry(now = Date.now()): string {
  return new Date(now + INVITE_VALIDITY_DAYS * 24 * 3600 * 1000).toISOString();
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function sendBrevo(
  brevoKey: string | undefined,
  to: string,
  subject: string,
  htmlContent: string,
): Promise<boolean> {
  if (!brevoKey) {
    console.error("BREVO_API_KEY manquante, email non envoyé");
    return false;
  }
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": brevoKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      sender: { name: "SwissBroker Pro", email: "noreply@swissbrokerpro.ch" },
      to: [{ email: to }],
      subject,
      htmlContent,
    }),
  });
  if (!res.ok) console.error("Brevo", res.status, await res.text());
  return res.ok;
}

/** Comment l'accès du collaborateur est couvert : offert (cabinet d'un compte
 *  interne SwissBroker Pro), payé par le cabinet, ou à sa charge. */
export type SeatMode = "free" | "cabinet" | "self";

export function seatModeOf(payer: "cabinet" | "self" | null, patronPlan: string | null | undefined): SeatMode {
  if (payer !== "cabinet") return "self";
  return patronPlan === "internal" ? "free" : "cabinet";
}

const PRICE_LINE = "99 CHF/an";

export function cabinetInviteEmail(opts: {
  firstName: string;
  cabinetName: string;
  patronName: string;
  mode: SeatMode;
  link: string;
}): { subject: string; html: string } {
  const cab = escapeHtml(opts.cabinetName);
  const subject = `${opts.cabinetName} vous invite sur SwissBroker Pro`;
  const payLine =
    opts.mode === "free"
      ? "Votre accès à SwissBroker Pro est offert : vous n'avez rien à payer."
      : opts.mode === "cabinet"
        ? "Votre cotisation annuelle est prise en charge par le cabinet : vous n'avez rien à payer."
        : `Votre cotisation annuelle SwissBroker Pro (${PRICE_LINE}) est à votre charge : après avoir créé votre compte, vous la réglerez en ligne pour accéder à votre espace.`;
  const html = `
  <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; color:#0f172a;">
    <h2 style="color:#0f766e; margin:0 0 16px;">Rejoignez le cabinet ${cab}</h2>
    <p>Bonjour ${escapeHtml(opts.firstName)},</p>
    <p>${escapeHtml(opts.patronName)} vous invite à rejoindre le cabinet <strong>${cab}</strong> sur SwissBroker Pro.</p>
    <p>${payLine}</p>
    <p>Les rendez-vous que vous facturez à vos clients sont encaissés directement sur le compte du cabinet : vous n'avez pas de coordonnées bancaires à fournir.</p>
    <p style="margin:28px 0;">
      <a href="${opts.link}" style="background:#0f766e; color:#fff; padding:12px 20px; border-radius:8px; text-decoration:none; font-weight:600;">Rejoindre le cabinet</a>
    </p>
    <p style="font-size:13px; color:#475569;">Ce lien est valable ${INVITE_VALIDITY_DAYS} jours. S'il a expiré, demandez à ${escapeHtml(opts.patronName)} de vous le renvoyer.</p>
    <p style="color:#94a3b8; font-size:12px;">SwissBroker Pro</p>
  </div>`;
  return { subject, html };
}

/** Nom du cabinet, nom et e-mail du patron, et plan du patron. */
export async function cabinetContext(svc: Svc, rootId: string) {
  const [cab, root] = await Promise.all([
    rest<Array<{ name: string }>>(svc, `cabinets?root_id=eq.${rootId}&select=name`),
    rest<Array<{ first_name: string | null; last_name: string | null; email: string | null; plan: string }>>(
      svc,
      `profiles?id=eq.${rootId}&select=first_name,last_name,email,plan`,
    ),
  ]);
  const cabinetName = cab.data?.[0]?.name ?? "votre cabinet";
  const r = root.data?.[0];
  return {
    cabinetName,
    patronName: `${r?.first_name ?? ""} ${r?.last_name ?? ""}`.trim() || cabinetName,
    patronFirstName: r?.first_name ?? "",
    patronEmail: r?.email ?? null,
    patronPlan: r?.plan ?? null,
  };
}

/** Envoie (ou renvoie) l'e-mail d'invitation d'une ligne cabinet_invites. */
export async function sendCabinetInvite(
  svc: Svc,
  brevoKey: string | undefined,
  siteUrl: string,
  invite: { cabinet_root_id: string; email: string; first_name: string | null; payer: "cabinet" | "self"; token: string },
): Promise<boolean> {
  const ctx = await cabinetContext(svc, invite.cabinet_root_id);
  const { subject, html } = cabinetInviteEmail({
    firstName: invite.first_name ?? "",
    cabinetName: ctx.cabinetName,
    patronName: ctx.patronName,
    mode: seatModeOf(invite.payer, ctx.patronPlan),
    link: `${siteUrl}/rejoindre-cabinet/${invite.token}`,
  });
  return sendBrevo(brevoKey, invite.email, subject, html);
}

function shell(title: string, inner: string): string {
  return `
  <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; color:#0f172a;">
    <h2 style="color:#0f766e; margin:0 0 16px;">${title}</h2>
    ${inner}
    <p style="color:#94a3b8; font-size:12px; margin-top:28px;">SwissBroker Pro</p>
  </div>`;
}

function button(link: string, label: string): string {
  return `<p style="margin:28px 0;"><a href="${link}" style="background:#0f766e; color:#fff; padding:12px 20px; border-radius:8px; text-decoration:none; font-weight:600;">${label}</a></p>`;
}

/** Bienvenue au collaborateur, une fois son accès ouvert. */
export function cabinetWelcomeEmail(opts: { firstName: string; cabinetName: string; mode: SeatMode; siteUrl: string }) {
  const cab = escapeHtml(opts.cabinetName);
  const accessLine =
    opts.mode === "free"
      ? "Votre accès à SwissBroker Pro est offert : vous n'avez rien à payer."
      : opts.mode === "cabinet"
        ? "Votre cotisation annuelle est prise en charge par le cabinet."
        : "Votre cotisation annuelle est bien réglée : votre accès est actif.";
  return {
    subject: `Bienvenue dans le cabinet ${opts.cabinetName}`,
    html: shell(
      `Bienvenue dans le cabinet ${cab}`,
      `<p>Bonjour ${escapeHtml(opts.firstName)},</p>
       <p>Vous faites désormais partie du cabinet <strong>${cab}</strong> sur SwissBroker Pro. ${accessLine}</p>
       <p>Les rendez-vous que vous facturez à vos clients sont encaissés sur le compte du cabinet : vous n'avez aucun compte bancaire à fournir.</p>
       ${button(`${opts.siteUrl}/auth`, "Accéder à mon espace")}
       <p style="font-size:13px; color:#475569;">Connectez-vous avec votre adresse e-mail et le mot de passe choisi lors de votre inscription.</p>`,
    ),
  };
}

/** Dernière étape pour un collaborateur qui paie lui-même (rappels J+2, J+7, J+14). */
export function cabinetPaymentReminderEmail(opts: { firstName: string; cabinetName: string; siteUrl: string; reminder: 0 | 1 | 2 | 3 }) {
  const cab = escapeHtml(opts.cabinetName);
  const title = opts.reminder === 0 ? "Dernière étape : votre cotisation" : "Votre accès vous attend";
  const lead =
    opts.reminder === 0
      ? `Vous avez rejoint le cabinet <strong>${cab}</strong>. Il ne reste qu'une étape pour accéder à votre espace : régler votre cotisation annuelle SwissBroker Pro (${PRICE_LINE}).`
      : `Vous avez rejoint le cabinet <strong>${cab}</strong>, mais votre cotisation annuelle (${PRICE_LINE}) n'est pas encore réglée : votre espace reste fermé tant que le paiement n'est pas reçu.`;
  return {
    subject: opts.reminder === 0 ? `${opts.cabinetName} : réglez votre cotisation pour accéder à votre espace` : `Rappel : votre cotisation SwissBroker Pro (${opts.cabinetName})`,
    html: shell(
      title,
      `<p>Bonjour ${escapeHtml(opts.firstName)},</p>
       <p>${lead}</p>
       ${button(`${opts.siteUrl}/auth`, "Régler ma cotisation")}
       <p style="font-size:13px; color:#475569;">Connectez-vous avec votre adresse e-mail et votre mot de passe : la page de paiement s'affiche directement.</p>`,
    ),
  };
}

/** Au patron : un collaborateur a rejoint le cabinet, ou vient de régler sa cotisation. */
export function cabinetPatronEmail(opts: {
  patronFirstName: string;
  memberName: string;
  cabinetName: string;
  event: "joined" | "joined_payment_pending" | "paid";
  siteUrl: string;
}) {
  const who = escapeHtml(opts.memberName);
  const cab = escapeHtml(opts.cabinetName);
  const body =
    opts.event === "paid"
      ? `<p>${who} a réglé sa cotisation annuelle : son accès au cabinet <strong>${cab}</strong> est désormais actif.</p>`
      : opts.event === "joined_payment_pending"
        ? `<p>${who} a rejoint le cabinet <strong>${cab}</strong>. Son accès s'ouvrira dès qu'il aura réglé sa cotisation annuelle ; des rappels lui sont envoyés automatiquement.</p>`
        : `<p>${who} a rejoint le cabinet <strong>${cab}</strong>. Son accès est actif.</p>`;
  return {
    subject:
      opts.event === "paid" ? `${opts.memberName} a réglé sa cotisation` : `${opts.memberName} a rejoint votre cabinet`,
    html: shell(
      opts.event === "paid" ? "Cotisation réglée" : "Nouveau collaborateur",
      `<p>Bonjour ${escapeHtml(opts.patronFirstName)},</p>${body}${button(`${opts.siteUrl}/cabinet`, "Voir mon cabinet")}`,
    ),
  };
}

async function stripe(stripeKey: string, path: string, params?: Record<string, string>, method = "POST") {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: params || method === "DELETE" ? method : "GET",
    headers: {
      Authorization: `Bearer ${stripeKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params ? new URLSearchParams(params).toString() : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data };
}

export async function stripeGet(stripeKey: string, path: string) {
  return stripe(stripeKey, path, undefined, "GET");
}
export async function stripePost(stripeKey: string, path: string, params: Record<string, string>) {
  return stripe(stripeKey, path, params, "POST");
}
export async function stripeDelete(stripeKey: string, path: string) {
  return stripe(stripeKey, path, undefined, "DELETE");
}

/**
 * Un indépendant qui rejoint un cabinet qui paie pour lui : sa propre
 * cotisation n'est pas renouvelée (elle reste valable jusqu'à son échéance).
 * Les sièges payés par un cabinet (metadata kind=cabinet_seat) ne sont
 * jamais touchés ici.
 */
export async function stopOwnRenewals(stripeKey: string, email: string): Promise<number> {
  if (!stripeKey || !email) return 0;
  const customers = await stripeGet(stripeKey, `customers?email=${encodeURIComponent(email)}&limit=10`);
  let stopped = 0;
  for (const c of (customers.data?.data ?? []) as Array<{ id: string }>) {
    const subs = await stripeGet(stripeKey, `subscriptions?customer=${c.id}&status=active&limit=20`);
    for (const s of (subs.data?.data ?? []) as Array<{ id: string; cancel_at_period_end: boolean; metadata?: Record<string, string> }>) {
      if (s.metadata?.kind === "cabinet_seat" || s.cancel_at_period_end) continue;
      const r = await stripePost(stripeKey, `subscriptions/${s.id}`, { cancel_at_period_end: "true" });
      if (r.ok) stopped++;
    }
  }
  return stopped;
}

/** Session Stripe Checkout d'un siège payé par le cabinet (abonnement annuel). */
export async function createSeatCheckout(opts: {
  stripeKey: string;
  priceId: string;
  siteUrl: string;
  patronEmail: string | null;
  rootId: string;
  inviteId?: string;
  memberId?: string;
}): Promise<{ url: string; id: string }> {
  const meta: Record<string, string> = {
    kind: "cabinet_seat",
    cabinet_root_id: opts.rootId,
    ...(opts.inviteId ? { cabinet_invite_id: opts.inviteId } : {}),
    ...(opts.memberId ? { cabinet_member_id: opts.memberId } : {}),
  };
  const params: Record<string, string> = {
    "payment_method_types[0]": "card",
    mode: "subscription",
    "line_items[0][price]": opts.priceId,
    "line_items[0][quantity]": "1",
    client_reference_id: opts.rootId,
    success_url: `${opts.siteUrl}/cabinet?siege=ok`,
    cancel_url: `${opts.siteUrl}/cabinet?siege=annule`,
  };
  if (opts.patronEmail) params.customer_email = opts.patronEmail;
  for (const [k, v] of Object.entries(meta)) {
    params[`metadata[${k}]`] = v;
    params[`subscription_data[metadata][${k}]`] = v;
  }
  const r = await stripePost(opts.stripeKey, "checkout/sessions", params);
  if (!r.ok || !r.data?.url) throw new Error(r.data?.error?.message ?? "Erreur Stripe");
  return { url: r.data.url as string, id: r.data.id as string };
}
