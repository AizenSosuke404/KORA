-- ============================================================
-- Kora Jarvis — schéma Supabase
-- À coller dans Supabase > SQL Editor > New query > Run.
-- Rejouable : peut être relancé sans casser les données.
-- ============================================================

-- ---------- Tables ----------

create table if not exists public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Utilisateur',
  role         text not null default 'user' check (role in ('admin','user')),
  created_at   timestamptz not null default now()
);

create table if not exists public.settings (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  auto_reply  boolean not null default false,
  notif       boolean not null default true,
  zen         boolean not null default false,
  theme       text not null default 'Sombre' check (theme in ('Sombre','Clair','Auto')),
  model       text not null default 'Auto',
  tone        text not null default 'Décontracté',
  retention_days integer not null default 0 check (retention_days between 0 and 3650), -- 0 = tout garder ; sinon suppression auto des conversations et de l'historique plus anciens
  updated_at  timestamptz not null default now()
);

create table if not exists public.conversations (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  title       text not null default 'Nouvelle conversation',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.messages (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null references public.conversations(id) on delete cascade,
  user_id          uuid not null references auth.users(id) on delete cascade,
  role             text not null check (role in ('user','assistant')),
  content          text not null default '',
  model            text,
  attachments      jsonb not null default '[]'::jsonb,
  created_at       timestamptz not null default now()
);

create table if not exists public.contacts (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  name        text not null,
  app         text not null default 'WhatsApp',
  phone       text,
  auto_reply  boolean not null default false,
  mode        text not null default 'default',
  note        text,
  created_at  timestamptz not null default now()
);
-- Bases déjà créées : ajoute le mode de réponse et la consigne par contact (sans risque si déjà présents)
alter table public.contacts add column if not exists mode text not null default 'default';
alter table public.contacts add column if not exists note text;

create table if not exists public.tasks (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  title       text not null,
  done        boolean not null default false,
  created_at  timestamptz not null default now()
);

create table if not exists public.rules (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  text        text not null,
  created_at  timestamptz not null default now()
);

create table if not exists public.memories (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  content     text not null,
  created_at  timestamptz not null default now()
);

-- Journal des réponses automatiques (alimente « Messages répondus »)
create table if not exists public.activity (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  app           text not null default 'WhatsApp',
  contact_name  text not null default '',
  incoming      text not null default '',
  reply         text not null default '',
  status        text not null default 'replied' check (status in ('replied','skipped','error')),
  provider      text,
  created_at    timestamptz not null default now()
);

-- Appareils autorisés à faire répondre Kora en arrière-plan (jeton long durée).
-- On ne stocke que le hash SHA-256 du jeton.
create table if not exists public.devices (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  label       text not null default 'Téléphone',
  token_hash  text not null unique,
  last_seen   timestamptz,
  created_at  timestamptz not null default now()
);

-- ---------- Index ----------

create index if not exists idx_conv_user      on public.conversations(user_id, updated_at desc);
create index if not exists idx_msg_conv       on public.messages(conversation_id, created_at);
create index if not exists idx_msg_user       on public.messages(user_id);
create index if not exists idx_contacts_user  on public.contacts(user_id);
create index if not exists idx_tasks_user     on public.tasks(user_id, created_at desc);
create index if not exists idx_rules_user     on public.rules(user_id);
create index if not exists idx_mem_user       on public.memories(user_id);
create index if not exists idx_activity_user  on public.activity(user_id, created_at desc);
create index if not exists idx_devices_user   on public.devices(user_id);

-- ---------- Création automatique du profil ----------
-- Le tout premier compte créé devient administrateur (propriétaire).

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  first_user boolean;
begin
  select not exists (select 1 from public.profiles) into first_user;

  insert into public.profiles (id, display_name, role)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data->>'display_name',''), split_part(new.email,'@',1), 'Utilisateur'),
    case when first_user then 'admin' else 'user' end
  )
  on conflict (id) do nothing;

  insert into public.settings (user_id) values (new.id)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Mise à jour automatique de la date des conversations ----------

create or replace function public.touch_conversation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.conversations set updated_at = now() where id = new.conversation_id;
  return new;
end;
$$;

drop trigger if exists on_message_created on public.messages;
create trigger on_message_created
  after insert on public.messages
  for each row execute function public.touch_conversation();

-- ---------- Sécurité : RLS (séparation stricte des données) ----------
-- Le backend utilise la clé service_role (qui contourne la RLS) mais filtre
-- toujours par user_id. La RLS protège en plus contre tout accès direct.

alter table public.profiles       enable row level security;
alter table public.settings       enable row level security;
alter table public.conversations  enable row level security;
alter table public.messages       enable row level security;
alter table public.contacts       enable row level security;
alter table public.tasks          enable row level security;
alter table public.rules          enable row level security;
alter table public.memories       enable row level security;
alter table public.activity       enable row level security;
alter table public.devices        enable row level security;

-- profiles : chacun voit le sien, l'admin voit tout ; seul display_name est modifiable
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (
    id = auth.uid()
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  );
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
revoke update on public.profiles from authenticated;
grant  update (display_name) on public.profiles to authenticated;

-- tables « mes lignes uniquement »
do $$
declare t text;
begin
  foreach t in array array['settings','conversations','messages','contacts','tasks','rules','memories']
  loop
    execute format('drop policy if exists %I on public.%I', t || '_own', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())',
      t || '_own', t);
  end loop;
end $$;

-- activity : lecture seule pour le client
drop policy if exists activity_select on public.activity;
create policy activity_select on public.activity for select to authenticated
  using (user_id = auth.uid());

-- devices : aucune policy => inaccessible côté client (backend uniquement)

-- anon : rien du tout
revoke all on all tables in schema public from anon;


-- ---------- Libérer de l'espace (offre gratuite Supabase = 500 Mo) ----------
-- Pour une base déjà créée avant l'ajout de la rétention, exécute seulement ce bloc :
alter table public.settings add column if not exists retention_days integer not null default 0
  check (retention_days between 0 and 3650);

-- Les suppressions depuis l'app (Réglages > Données & stockage) et la purge automatique quotidienne
-- passent par le backend. Cette fonction est un secours manuel (SQL Editor) :
--   select public.purge_user_data('<user_id>', 30);   -- supprime ce qui a plus de 30 jours (0 = tout)
create or replace function public.purge_user_data(p_user uuid, p_days integer)
returns void language plpgsql security definer set search_path = public as $$
declare cutoff timestamptz := case when p_days <= 0 then now() + interval '1 minute' else now() - make_interval(days => p_days) end;
begin
  delete from public.messages      where user_id = p_user and created_at < cutoff;
  delete from public.conversations where user_id = p_user and updated_at < cutoff;
  delete from public.activity      where user_id = p_user and created_at < cutoff;
end $$;
revoke all on function public.purge_user_data(uuid, integer) from public, anon, authenticated;


-- Rendez-vous automatiques (à exécuter une fois si ta base existe déjà)
alter table public.tasks add column if not exists due_at timestamptz;
alter table public.tasks add column if not exists status text not null default 'confirmed';
alter table public.tasks add column if not exists contact_name text;
alter table public.settings add column if not exists availability text;
alter table public.settings add column if not exists game_until timestamptz;
alter table public.settings add column if not exists busy_reason text;
alter table public.settings add column if not exists busy_since timestamptz;
alter table public.settings add column if not exists busy_auto boolean not null default false;
