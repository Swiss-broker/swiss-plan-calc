-- Rappels de paiement aux collaborateurs qui paient eux-mêmes leur
-- cotisation : J+2, J+7 et J+14 après leur arrivée dans le cabinet, tant que
-- le paiement n'est pas reçu (envoyés par la fonction « cabinet »).
alter table public.profiles
  add column if not exists cabinet_payment_reminders_sent smallint not null default 0;

-- Jeton privé protégeant l'appel planifié (même mécanisme que les autres rappels).
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'internal_cabinet_reminder_token') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'internal_cabinet_reminder_token');
  end if;
end $$;

create or replace function public.run_cabinet_payment_reminders()
returns void language plpgsql security definer
set search_path to 'public', 'pg_temp', 'net', 'vault' as $function$
begin
  perform net.http_post(
    url := 'https://ihepboeaudnxqxijeykl.supabase.co/functions/v1/cabinet',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-internal-token', (select decrypted_secret from vault.decrypted_secrets where name = 'internal_cabinet_reminder_token')
    ),
    body := '{"action":"payment_reminders"}'::jsonb
  );
end;
$function$;
revoke all on function public.run_cabinet_payment_reminders() from public, anon, authenticated;

select cron.unschedule('cabinet-payment-reminders-daily')
where exists (select 1 from cron.job where jobname = 'cabinet-payment-reminders-daily');
select cron.schedule('cabinet-payment-reminders-daily', '30 8 * * *', 'select public.run_cabinet_payment_reminders();');

-- Le collaborateur ne lit pas la fiche de son patron : cette fonction lui dit
-- seulement si son accès est offert (cabinet d'un compte interne).
create or replace function public.cabinet_seats_are_free(_root uuid)
returns boolean language sql stable security definer
set search_path to 'public', 'pg_temp' as $$
  select coalesce((select plan = 'internal' from public.profiles where id = _root), false)
    and (_root = auth.uid() or _root = public.cabinet_root_of(auth.uid()));
$$;
revoke all on function public.cabinet_seats_are_free(uuid) from public, anon;
grant execute on function public.cabinet_seats_are_free(uuid) to authenticated;
