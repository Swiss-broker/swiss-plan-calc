// Rattache à un client (et à l'un de ses dossiers ouverts) une simulation
// enregistrée depuis un calculateur ouvert hors dossier client, qui n'était
// jusque-là rangée que dans l'Historique.
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useClientCases } from "@/hooks/useClientCases";
import { useT } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export function AttachSimulationDialog({
  simulation,
  onOpenChange,
}: {
  simulation: { id: string; title: string } | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { user } = useAuth();
  const t = useT();
  const qc = useQueryClient();
  const [clientId, setClientId] = useState("");
  const [caseId, setCaseId] = useState("none");

  useEffect(() => {
    if (simulation) {
      setClientId("");
      setCaseId("none");
    }
  }, [simulation]);

  const { data: clients = [], isLoading } = useQuery({
    queryKey: ["clients-attach", user?.id],
    enabled: !!user && !!simulation,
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

  const { cases } = useClientCases(clientId || undefined);
  const openCases = cases.filter((c) => c.status === "open");

  const attach = useMutation({
    mutationFn: async () => {
      const { error } = await supabase
        .from("simulation_history")
        .update({ client_id: clientId, case_id: caseId === "none" ? null : caseId })
        .eq("id", simulation!.id)
        .eq("broker_id", user!.id);
      if (error) throw error;
    },
    onSuccess: () => {
      const c = clients.find((x) => x.id === clientId);
      toast.success(t("attach.toast.ok", { name: c ? `${c.first_name} ${c.last_name}` : t("attach.toast.ok_generic") }));
      qc.invalidateQueries({ queryKey: ["simulation-history"] });
      qc.invalidateQueries({ queryKey: ["case-simulations"] });
      onOpenChange(false);
    },
    onError: () => toast.error(t("attach.toast.error")),
  });

  return (
    <Dialog open={!!simulation} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("attach.title")}</DialogTitle>
          <DialogDescription>{t("attach.desc", { title: simulation?.title ?? "" })}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>{t("attach.client")}</Label>
            {!isLoading && clients.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("attach.no_clients")}{" "}
                <Link to="/clients/new" className="text-primary hover:underline">
                  {t("attach.create_client")}
                </Link>
              </p>
            ) : (
              <Select
                value={clientId}
                onValueChange={(v) => {
                  setClientId(v);
                  setCaseId("none");
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder={t("attach.client.placeholder")} />
                </SelectTrigger>
                <SelectContent>
                  {clients.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.last_name} {c.first_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          {clientId && (
            <div className="space-y-1.5">
              <Label>{t("attach.case")}</Label>
              <Select value={caseId} onValueChange={setCaseId}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t("attach.case.none")}</SelectItem>
                  {openCases.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {t("attach.case.item", { title: c.title })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("attach.cancel")}
          </Button>
          <Button onClick={() => attach.mutate()} disabled={!clientId || attach.isPending} className="gap-2">
            {attach.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("attach.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
