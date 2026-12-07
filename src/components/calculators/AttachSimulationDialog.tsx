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
      toast.success(`Simulation rattachée à ${c ? `${c.first_name} ${c.last_name}` : "ce client"}.`);
      qc.invalidateQueries({ queryKey: ["simulation-history"] });
      qc.invalidateQueries({ queryKey: ["case-simulations"] });
      onOpenChange(false);
    },
    onError: () => toast.error("La simulation n'a pas pu être rattachée. Réessayez."),
  });

  return (
    <Dialog open={!!simulation} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Rattacher à un client</DialogTitle>
          <DialogDescription>
            « {simulation?.title} » a été enregistrée sans client. Choisissez le client et, si besoin, son
            dossier : la simulation y sera rangée et reprise dans sa synthèse.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Client</Label>
            {!isLoading && clients.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Vous n'avez encore aucun client.{" "}
                <Link to="/clients/new" className="text-primary hover:underline">
                  Créer un client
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
                  <SelectValue placeholder="Choisir un client" />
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
              <Label>Dossier</Label>
              <Select value={caseId} onValueChange={setCaseId}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Sans dossier (fiche du client)</SelectItem>
                  {openCases.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      Dossier : {c.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Annuler
          </Button>
          <Button onClick={() => attach.mutate()} disabled={!clientId || attach.isPending} className="gap-2">
            {attach.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            Rattacher
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
