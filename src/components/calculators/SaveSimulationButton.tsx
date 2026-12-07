import { useEffect, useState } from "react";
import { Bookmark, Loader2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useT } from "@/contexts/LanguageContext";
import type { SimulationKind } from "@/lib/history/types";
import { useClientCases } from "@/hooks/useClientCases";

export function SaveSimulationButton({
  kind,
  inputs,
  summary,
  defaultTitle,
  disabled,
  disabledReason,
}: {
  kind: SimulationKind;
  inputs: Record<string, unknown>;
  summary: Record<string, unknown>;
  defaultTitle?: string;
  /** Empêche la sauvegarde tant qu'une donnée asynchrone (ex. taux marginal
   *  repris du fiscal global) n'est pas encore arrivée — évite de figer une
   *  valeur par défaut dans la simulation enregistrée par pure course de
   *  vitesse entre le clic et la requête réseau. */
  disabled?: boolean;
  /** Message affiché au survol quand disabled est vrai. */
  disabledReason?: string;
}) {
  const { user } = useAuth();
  const t = useT();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(defaultTitle ?? "");
  // Le titre proposé suit la simulation en cours (canton, âge, montants du
  // client) tant que le conseiller ne l'a pas modifié lui-même : sans cela,
  // il restait figé sur les valeurs par défaut du calculateur au chargement
  // de la page (« Fiscal global GE » pour un client vaudois).
  const [titleEdited, setTitleEdited] = useState(false);
  useEffect(() => {
    if (!titleEdited) setTitle(defaultTitle ?? "");
  }, [defaultTitle, titleEdited]);
  const [note, setNote] = useState("");
  const [clientId, setClientId] = useState<string>("none");
  const [tagsRaw, setTagsRaw] = useState("");
  // Dossier actif (?caseId=xxx, posé par ClientCalculatorBar quand un
  // calculateur est ouvert depuis une fiche client avec un dossier actif) —
  // rattaché automatiquement, aucun sélecteur manuel : on est "dans" le
  // dossier, tout ce qu'on enregistre y va. Absent en usage autonome
  // (menu latéral, sans client).
  const [caseId, setCaseId] = useState<string | null>(null);
  // Dossier choisi manuellement quand le client est sélectionné dans ce
  // dialogue (pas de caseId dans l'URL, ex. calculateur lancé depuis le menu
  // latéral) — sans ce choix explicite, la simulation partait silencieusement
  // dans "Historique (avant dossiers)" même pour un usage récent, ce qui l'y
  // rendait difficile à retrouver.
  const [manualCaseId, setManualCaseId] = useState<string>("none");

  // Pré-remplir depuis l'URL si on est lancé depuis une fiche client (?clientId=xxx&caseId=yyy)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const cid = params.get("clientId");
    if (cid) setClientId(cid);
    setCaseId(params.get("caseId"));
  }, []);

  const { cases: manualClientCases } = useClientCases(
    !caseId && clientId !== "none" ? clientId : undefined,
  );
  const openManualCases = manualClientCases.filter((c) => c.status === "open");

  const { data: clients = [] } = useQuery({
    queryKey: ["clients-mini", user?.id],
    enabled: !!user && open,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clients")
        .select("id, first_name, last_name")
        .eq("broker_id", user!.id)
        .eq("archived", false)
        .order("last_name");
      if (error) throw error;
      return data ?? [];
    },
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!user) throw new Error(t("save_sim.error.unauth"));
      const tags = tagsRaw
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean);
      const payload = {
        broker_id: user.id,
        client_id: clientId === "none" ? null : clientId,
        case_id: caseId ?? (manualCaseId === "none" ? null : manualCaseId),
        kind: kind as never,
        title: title.trim() || (defaultTitle ?? t("save_sim.default_title")),
        note: note.trim() || null,
        inputs: inputs as never,
        summary: summary as never,
        tags,
      };
      const { error } = await supabase.from("simulation_history").insert(payload as never);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["simulation-history"] });
      toast.success(t("save_sim.toast.success"));
      setOpen(false);
      setTitle(defaultTitle ?? "");
      setTitleEdited(false);
      setNote("");
      setTagsRaw("");
      setManualCaseId("none");
      // Conserver le clientId pré-rempli depuis l'URL
      if (typeof window !== "undefined") {
        const cid = new URLSearchParams(window.location.search).get("clientId");
        setClientId(cid ?? "none");
      } else {
        setClientId("none");
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          className="shine gap-2"
          disabled={disabled}
          title={disabled ? disabledReason : undefined}
        >
          <Bookmark className="h-4 w-4" />
          {t("common.save")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("save_sim.title")}</DialogTitle>
          <DialogDescription>{t("save_sim.description")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-muted-foreground">
              {t("save_sim.field.title")}
            </Label>
            <Input
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setTitleEdited(true);
              }}
              placeholder={defaultTitle ?? t("save_sim.placeholder.title")}
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-muted-foreground">
              {t("save_sim.field.note")}
            </Label>
            <Textarea
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t("save_sim.placeholder.note")}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-xs font-medium text-muted-foreground">
                {t("save_sim.field.client")}
              </Label>
              {caseId ? (
                <div className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-sm text-muted-foreground">
                  {clients.find((c) => c.id === clientId)
                    ? `${clients.find((c) => c.id === clientId)?.last_name} ${clients.find((c) => c.id === clientId)?.first_name}`
                    : t("save_sim.client.none")}
                  <span className="ml-auto text-[10px]">Dossier actif</span>
                </div>
              ) : (
                <Select
                  value={clientId}
                  onValueChange={(v) => {
                    setClientId(v);
                    setManualCaseId("none");
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{t("save_sim.client.none")}</SelectItem>
                    {clients.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.last_name} {c.first_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {!caseId && clientId !== "none" && openManualCases.length > 0 && (
                <div className="space-y-1">
                  <Select value={manualCaseId} onValueChange={setManualCaseId}>
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Sans dossier (Historique)</SelectItem>
                      {openManualCases.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          Dossier : {c.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-[10px] text-muted-foreground">
                    Sans dossier choisi, cette simulation sera rangée dans "Historique" et plus
                    difficile à retrouver.
                  </p>
                </div>
              )}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-medium text-muted-foreground">
                {t("save_sim.field.tags")}
              </Label>
              <Input
                value={tagsRaw}
                onChange={(e) => setTagsRaw(e.target.value)}
                placeholder={t("save_sim.placeholder.tags")}
              />
            </div>
          </div>
        </div>
        {!caseId && clientId === "none" && (
          <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-100">
            {t("save_sim.client.none_hint")}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
