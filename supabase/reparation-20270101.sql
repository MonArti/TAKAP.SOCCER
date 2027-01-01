-- TAKAP SOCCER réparation 2027-01-01 — projet djocnepyiqtorpsrkjpq uniquement
-- Application d'origine uniquement : aucun poste/ville joueur/date de naissance, aucune recherche recrutement publique.
-- Recrutement futur : interface admin séparée ou SQL direct, données protégées, jamais public.
-- Unification équipes sur equipes/equipe_membres (hub/défis/tournois/matchs y pointent déjà)
begin;

-- Compteurs équipes complets
alter table public.equipes add column if not exists nb_nuls integer not null default 0;
alter table public.equipes add column if not exists points integer not null default 0;
alter table public.equipes add column if not exists buts_pour integer not null default 0;
alter table public.equipes add column if not exists buts_contre integer not null default 0;
update public.equipes set nb_victoires=coalesce(nb_victoires,0), nb_defaites=coalesce(nb_defaites,0), nb_matchs=coalesce(nb_matchs,0);
alter table public.equipes alter column nb_victoires set default 0;
alter table public.equipes alter column nb_defaites set default 0;
alter table public.equipes alter column nb_matchs set default 0;

-- Match rattachable à un tournoi
alter table public.matchs add column if not exists tournoi_id uuid references public.tournois(id) on delete set null;
create index if not exists idx_matchs_tournoi on public.matchs(tournoi_id);
alter table public.matchs drop constraint if exists matchs_score_check;
alter table public.matchs add constraint matchs_score_check check ((score_domicile is null or score_domicile>=0) and (score_exterieur is null or score_exterieur>=0));

-- Recalcul idempotent compteurs équipe depuis matchs terminés avec score
create or replace function public.refresh_equipe_counters(p_equipe uuid)
returns void language plpgsql security definer set search_path=public as $$
begin
  if p_equipe is null then return; end if;
  update public.equipes e set
    nb_matchs = s.nb, nb_victoires=s.v, nb_defaites=s.d, nb_nuls=s.n,
    points = s.v*3 + s.n, buts_pour=s.bp, buts_contre=s.bc
  from (
    select count(*)::int nb,
      count(*) filter (where (equipe_domicile_id=p_equipe and score_domicile>score_exterieur) or (equipe_exterieur_id=p_equipe and score_exterieur>score_domicile))::int v,
      count(*) filter (where (equipe_domicile_id=p_equipe and score_domicile<score_exterieur) or (equipe_exterieur_id=p_equipe and score_exterieur<score_domicile))::int d,
      count(*) filter (where score_domicile=score_exterieur)::int n,
      coalesce(sum(case when equipe_domicile_id=p_equipe then score_domicile else score_exterieur end),0)::int bp,
      coalesce(sum(case when equipe_domicile_id=p_equipe then score_exterieur else score_domicile end),0)::int bc
    from public.matchs
    where statut='termine' and score_domicile is not null and score_exterieur is not null
      and (equipe_domicile_id=p_equipe or equipe_exterieur_id=p_equipe)
      and equipe_domicile_id is not null and equipe_exterieur_id is not null
      and equipe_domicile_id <> equipe_exterieur_id
  ) s where e.id=p_equipe;
end $$;

create or replace function public.refresh_tournoi_participant(p_tournoi uuid, p_equipe uuid)
returns void language plpgsql security definer set search_path=public as $$
begin
  if p_tournoi is null or p_equipe is null then return; end if;
  update public.tournoi_participants tp set points=s.pts, buts_pour=s.bp, buts_contre=s.bc
  from (
    select coalesce(sum(case
      when (equipe_domicile_id=p_equipe and score_domicile>score_exterieur) or (equipe_exterieur_id=p_equipe and score_exterieur>score_domicile) then 3
      when score_domicile=score_exterieur then 1 else 0 end),0)::int pts,
      coalesce(sum(case when equipe_domicile_id=p_equipe then score_domicile else score_exterieur end),0)::int bp,
      coalesce(sum(case when equipe_domicile_id=p_equipe then score_exterieur else score_domicile end),0)::int bc
    from public.matchs
    where tournoi_id=p_tournoi and statut='termine' and score_domicile is not null and score_exterieur is not null
      and (equipe_domicile_id=p_equipe or equipe_exterieur_id=p_equipe)
      and equipe_domicile_id is not null and equipe_exterieur_id is not null
      and equipe_domicile_id <> equipe_exterieur_id
  ) s where tp.tournoi_id=p_tournoi and tp.equipe_id=p_equipe;
end $$;

create or replace function public.trg_match_counters()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if tg_op in ('UPDATE','DELETE') then
    perform public.refresh_equipe_counters(old.equipe_domicile_id);
    perform public.refresh_equipe_counters(old.equipe_exterieur_id);
    perform public.refresh_tournoi_participant(old.tournoi_id, old.equipe_domicile_id);
    perform public.refresh_tournoi_participant(old.tournoi_id, old.equipe_exterieur_id);
  end if;
  if tg_op in ('INSERT','UPDATE') then
    perform public.refresh_equipe_counters(new.equipe_domicile_id);
    perform public.refresh_equipe_counters(new.equipe_exterieur_id);
    perform public.refresh_tournoi_participant(new.tournoi_id, new.equipe_domicile_id);
    perform public.refresh_tournoi_participant(new.tournoi_id, new.equipe_exterieur_id);
    return new;
  end if;
  return old;
end $$;
drop trigger if exists trg_matchs_counters on public.matchs;
create trigger trg_matchs_counters after insert or update of statut,score_domicile,score_exterieur,equipe_domicile_id,equipe_exterieur_id,tournoi_id or delete on public.matchs
for each row execute function public.trg_match_counters();

-- Notifications match_created: organisateur + membres des équipes du match
create or replace function public.trg_notify_match_created()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  insert into public.notifications(user_id,type,content)
  select distinct uid,'match_created','Nouveau match créé : '||new.lieu||' le '||to_char(new.date_match,'DD/MM/YYYY')||' à '||to_char(new.heure_match,'HH24:MI')
  from (
    select new.organisateur_id uid
    union select joueur_id from public.equipe_membres where equipe_id in (new.equipe_domicile_id,new.equipe_exterieur_id)
  ) s where uid is not null;
  return new;
end $$;
drop trigger if exists trg_matchs_notify_created on public.matchs;
create trigger trg_matchs_notify_created after insert on public.matchs
for each row execute function public.trg_notify_match_created();

-- Notifications new_rating
create or replace function public.trg_notify_new_rating()
returns trigger language plpgsql security definer set search_path=public as $$
declare v_pseudo text;
begin
  select pseudo into v_pseudo from public.profiles where id=new.donneur_id;
  insert into public.notifications(user_id,type,content)
  values(new.receveur_id,'new_rating','Nouvelle note reçue : '||new.note||'/5 de '||coalesce(v_pseudo,'un joueur'));
  return new;
end $$;
drop trigger if exists trg_notes_notify on public.notes;
create trigger trg_notes_notify after insert on public.notes
for each row execute function public.trg_notify_new_rating();

-- Notifications rank_changed: rang top note change et joueur dans top 10
create or replace function public.trg_notify_rank_changed()
returns trigger language plpgsql security definer set search_path=public as $$
declare old_rank int; new_rank int;
begin
  if new.note_moyenne is distinct from old.note_moyenne and new.nb_matchs>0 then
    select count(*)+1 into old_rank from public.profiles where id<>new.id and nb_matchs>0 and note_moyenne>old.note_moyenne;
    select count(*)+1 into new_rank from public.profiles where id<>new.id and nb_matchs>0 and note_moyenne>new.note_moyenne;
    if new_rank<=10 and new_rank is distinct from old_rank then
      insert into public.notifications(user_id,type,content)
      values(new.id,'rank_changed','Ton classement note change : '||new_rank||'e avec '||new.note_moyenne||'/5');
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_profiles_rank_notify on public.profiles;
create trigger trg_profiles_rank_notify after update of note_moyenne on public.profiles
for each row execute function public.trg_notify_rank_changed();

-- Realtime chat/admin/notifications
do $$
declare t text;
begin
  foreach t in array array['messages_match','matchs','participations','notes','notifications','profiles','equipes','equipe_membres','defis','tournois','tournoi_participants','stats_match_joueur']
  loop
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
      execute format('alter publication supabase_realtime add table public.%I',t);
    end if;
  end loop;
end $$;

-- Recalcul initial
do $$ declare r record; begin
  for r in select id from public.equipes loop perform public.refresh_equipe_counters(r.id); end loop;
  for r in select tournoi_id,equipe_id from public.tournoi_participants loop perform public.refresh_tournoi_participant(r.tournoi_id,r.equipe_id); end loop;
end $$;

commit;

-- Complément: match_created aussi quand les équipes sont rattachées après création (parcours UI)
create or replace function public.trg_notify_match_teams_attached()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if (old.equipe_domicile_id is null and new.equipe_domicile_id is not null)
     or (old.equipe_exterieur_id is null and new.equipe_exterieur_id is not null) then
    insert into public.notifications(user_id,type,content)
    select distinct joueur_id,'match_created','Nouveau match créé : '||new.lieu||' le '||to_char(new.date_match,'DD/MM/YYYY')||' à '||to_char(new.heure_match,'HH24:MI')
    from public.equipe_membres
    where equipe_id in (new.equipe_domicile_id,new.equipe_exterieur_id)
      and joueur_id <> new.organisateur_id
      and not exists (select 1 from public.notifications n where n.user_id=joueur_id and n.type='match_created'
        and n.content like 'Nouveau match créé : '||new.lieu||'%' and n.created_at > now()-interval '10 minutes');
  end if;
  return new;
end $$;
drop trigger if exists trg_matchs_notify_teams on public.matchs;
create trigger trg_matchs_notify_teams after update of equipe_domicile_id,equipe_exterieur_id on public.matchs
for each row execute function public.trg_notify_match_teams_attached();
