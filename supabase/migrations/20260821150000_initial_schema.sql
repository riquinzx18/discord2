-- JanjaFDP: persistent Supabase schema, authorization and realtime access.
-- All user-facing tables have RLS enabled. Privileged mutations are performed
-- by narrowly-scoped RPCs that always validate auth.uid().

create schema if not exists private;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null check (char_length(username) between 3 and 24),
  avatar_color text not null default '#5865f2' check (avatar_color ~ '^#[0-9A-Fa-f]{6}$'),
  avatar_url text,
  custom_status text not null default '' check (char_length(custom_status) <= 64),
  about_me text not null default '' check (char_length(about_me) <= 190),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index profiles_username_lower_key on public.profiles (lower(username));

create table public.servers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  icon text,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  invite_code text not null unique default substr(replace(gen_random_uuid()::text, '-', ''), 1, 8),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.channels (
  id uuid primary key default gen_random_uuid(),
  server_id uuid not null references public.servers(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  type text not null default 'text' check (type in ('text', 'voice')),
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.roles (
  id uuid primary key default gen_random_uuid(),
  server_id uuid not null references public.servers(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  color text not null default '#99aab5' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  position integer not null default 0,
  can_manage_server boolean not null default false,
  can_manage_roles boolean not null default false,
  can_manage_channels boolean not null default false,
  can_kick_members boolean not null default false,
  can_manage_messages boolean not null default false,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index roles_one_default_per_server
  on public.roles (server_id) where is_default;

create table public.server_members (
  id uuid primary key default gen_random_uuid(),
  server_id uuid not null references public.servers(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  nickname text check (nickname is null or char_length(nickname) between 1 and 32),
  joined_at timestamptz not null default now(),
  unique (server_id, user_id)
);

create table public.member_roles (
  member_id uuid not null references public.server_members(id) on delete cascade,
  role_id uuid not null references public.roles(id) on delete cascade,
  primary key (member_id, role_id)
);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references public.channels(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  content text not null check (char_length(btrim(content)) between 1 and 4000),
  created_at timestamptz not null default now()
);

create index channels_server_order_idx on public.channels (server_id, type, position);
create index roles_server_position_idx on public.roles (server_id, position desc);
create index members_server_idx on public.server_members (server_id);
create index members_user_idx on public.server_members (user_id);
create index member_roles_role_idx on public.member_roles (role_id);
create index messages_channel_created_idx on public.messages (channel_id, created_at);
create index messages_user_idx on public.messages (user_id);
create index servers_owner_idx on public.servers (owner_id);

create or replace function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger profiles_touch_updated_at before update on public.profiles
for each row execute function private.touch_updated_at();
create trigger servers_touch_updated_at before update on public.servers
for each row execute function private.touch_updated_at();
create trigger channels_touch_updated_at before update on public.channels
for each row execute function private.touch_updated_at();
create trigger roles_touch_updated_at before update on public.roles
for each row execute function private.touch_updated_at();

create or replace function private.protect_server_owner()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.owner_id <> old.owner_id then
    raise exception 'A propriedade do servidor não pode ser alterada';
  end if;
  return new;
end;
$$;

create trigger servers_protect_owner before update on public.servers
for each row execute function private.protect_server_owner();

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  base_name text;
  candidate text;
  palette text[] := array['#f23f43', '#f0b232', '#23a55a', '#5865f2', '#eb459e', '#faa61a'];
  color_index integer;
begin
  base_name := btrim(coalesce(new.raw_user_meta_data ->> 'username', split_part(new.email, '@', 1), 'usuario'));
  if char_length(base_name) < 3 then base_name := 'usuario'; end if;
  candidate := left(base_name, 24);
  if exists (select 1 from public.profiles where lower(username) = lower(candidate)) then
    candidate := left(base_name, 15) || '_' || left(replace(new.id::text, '-', ''), 8);
  end if;
  color_index := (get_byte(decode(left(replace(new.id::text, '-', ''), 2), 'hex'), 0) % array_length(palette, 1)) + 1;

  insert into public.profiles (id, username, avatar_color)
  values (new.id, candidate, palette[color_index]);
  return new;
end;
$$;

create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_auth_user();

create or replace function private.is_server_member(p_server_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user_id is not null and exists (
    select 1 from public.server_members sm
    where sm.server_id = p_server_id and sm.user_id = p_user_id
  );
$$;

create or replace function private.is_server_owner(p_server_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user_id is not null and exists (
    select 1 from public.servers s
    where s.id = p_server_id and s.owner_id = p_user_id
  );
$$;

create or replace function private.has_permission(p_server_id uuid, p_user_id uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.is_server_owner(p_server_id, p_user_id) or exists (
    select 1
    from public.server_members sm
    join public.member_roles mr on mr.member_id = sm.id
    join public.roles r on r.id = mr.role_id
    where sm.server_id = p_server_id
      and sm.user_id = p_user_id
      and case p_permission
        when 'can_manage_server' then r.can_manage_server
        when 'can_manage_roles' then r.can_manage_roles
        when 'can_manage_channels' then r.can_manage_channels
        when 'can_kick_members' then r.can_kick_members
        when 'can_manage_messages' then r.can_manage_messages
        else false
      end
  );
$$;

create or replace function private.can_grant_permissions(
  p_server_id uuid,
  p_user_id uuid,
  p_manage_server boolean,
  p_manage_roles boolean,
  p_manage_channels boolean,
  p_kick_members boolean,
  p_manage_messages boolean
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.is_server_owner(p_server_id, p_user_id)
    or (
      not p_manage_server
      and not p_manage_roles
      and (not p_manage_channels or private.has_permission(p_server_id, p_user_id, 'can_manage_channels'))
      and (not p_kick_members or private.has_permission(p_server_id, p_user_id, 'can_kick_members'))
      and (not p_manage_messages or private.has_permission(p_server_id, p_user_id, 'can_manage_messages'))
    );
$$;

create or replace function private.can_manage_role(p_role_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.roles r
    where r.id = p_role_id
      and (
        private.is_server_owner(r.server_id, p_user_id)
        or (
          private.has_permission(r.server_id, p_user_id, 'can_manage_roles')
          and not r.is_default
          and not r.can_manage_server
          and not r.can_manage_roles
        )
      )
  );
$$;

create or replace function private.channel_server_id(p_channel_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.server_id from public.channels c where c.id = p_channel_id;
$$;

create or replace function private.can_access_realtime_topic(p_topic text, p_user_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  channel_text text;
  channel_uuid uuid;
  server_uuid uuid;
begin
  if p_user_id is null or p_topic !~ '^(text|voice):[0-9a-fA-F-]{36}$' then return false; end if;
  channel_text := split_part(p_topic, ':', 2);
  begin
    channel_uuid := channel_text::uuid;
  exception when invalid_text_representation then
    return false;
  end;
  select c.server_id into server_uuid from public.channels c where c.id = channel_uuid;
  return server_uuid is not null and private.is_server_member(server_uuid, p_user_id);
end;
$$;

create or replace function private.bootstrap_server()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_uuid uuid;
  admin_uuid uuid;
  everyone_uuid uuid;
begin
  insert into public.channels (server_id, name, type, position)
  values
    (new.id, 'geral', 'text', 0),
    (new.id, 'Sala de Voz', 'voice', 0);

  insert into public.roles (
    server_id, name, color, position,
    can_manage_server, can_manage_roles, can_manage_channels,
    can_kick_members, can_manage_messages, is_default
  ) values (
    new.id, 'Admin', '#f0b232', 100,
    true, true, true, true, true, false
  ) returning id into admin_uuid;

  insert into public.roles (server_id, name, color, position, is_default)
  values (new.id, '@everyone', '#99aab5', 0, true)
  returning id into everyone_uuid;

  insert into public.server_members (server_id, user_id)
  values (new.id, new.owner_id)
  returning id into member_uuid;

  insert into public.member_roles (member_id, role_id)
  values (member_uuid, admin_uuid), (member_uuid, everyone_uuid);
  return new;
end;
$$;

create trigger servers_bootstrap_after_insert
after insert on public.servers
for each row execute function private.bootstrap_server();

-- Public RPCs. Every one rejects anonymous callers and derives the actor from auth.uid().
create or replace function public.create_server(p_name text)
returns public.servers
language plpgsql
security definer
set search_path = ''
as $$
declare result public.servers;
begin
  if auth.uid() is null then raise exception 'Não autenticado'; end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 80 then
    raise exception 'Nome do servidor inválido';
  end if;
  insert into public.servers (name, owner_id)
  values (btrim(p_name), auth.uid())
  returning * into result;
  return result;
end;
$$;

create or replace function public.join_server(p_invite_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  server_uuid uuid;
  member_uuid uuid;
  everyone_uuid uuid;
  already_joined boolean;
begin
  if auth.uid() is null then raise exception 'Não autenticado'; end if;
  select s.id into server_uuid from public.servers s where s.invite_code = btrim(p_invite_code);
  if server_uuid is null then raise exception 'Convite inválido ou expirado'; end if;

  select exists (
    select 1 from public.server_members sm
    where sm.server_id = server_uuid and sm.user_id = auth.uid()
  ) into already_joined;

  if not already_joined then
    insert into public.server_members (server_id, user_id)
    values (server_uuid, auth.uid()) returning id into member_uuid;
    select r.id into everyone_uuid from public.roles r
    where r.server_id = server_uuid and r.is_default limit 1;
    if everyone_uuid is not null then
      insert into public.member_roles (member_id, role_id) values (member_uuid, everyone_uuid);
    end if;
  end if;

  return jsonb_build_object('server_id', server_uuid, 'already_member', already_joined);
end;
$$;

create or replace function public.regenerate_invite(p_server_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare result text;
begin
  if auth.uid() is null then raise exception 'Não autenticado'; end if;
  if not private.has_permission(p_server_id, auth.uid(), 'can_manage_server') then
    raise exception 'Sem permissão';
  end if;
  update public.servers
  set invite_code = substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)
  where id = p_server_id returning invite_code into result;
  if result is null then raise exception 'Servidor não encontrado'; end if;
  return result;
end;
$$;

create or replace function public.get_my_permissions(p_server_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Não autenticado'; end if;
  if not private.is_server_member(p_server_id, auth.uid()) then raise exception 'Não é membro'; end if;
  return jsonb_build_object(
    'is_owner', private.is_server_owner(p_server_id, auth.uid()),
    'can_manage_server', private.has_permission(p_server_id, auth.uid(), 'can_manage_server'),
    'can_manage_roles', private.has_permission(p_server_id, auth.uid(), 'can_manage_roles'),
    'can_manage_channels', private.has_permission(p_server_id, auth.uid(), 'can_manage_channels'),
    'can_kick_members', private.has_permission(p_server_id, auth.uid(), 'can_kick_members'),
    'can_manage_messages', private.has_permission(p_server_id, auth.uid(), 'can_manage_messages')
  );
end;
$$;

create or replace function public.create_role(
  p_server_id uuid,
  p_name text,
  p_color text,
  p_permissions jsonb default '{}'::jsonb
)
returns public.roles
language plpgsql
security definer
set search_path = ''
as $$
declare
  result public.roles;
  manage_server boolean := coalesce((p_permissions ->> 'can_manage_server')::boolean, false);
  manage_roles boolean := coalesce((p_permissions ->> 'can_manage_roles')::boolean, false);
  manage_channels boolean := coalesce((p_permissions ->> 'can_manage_channels')::boolean, false);
  kick_members boolean := coalesce((p_permissions ->> 'can_kick_members')::boolean, false);
  manage_messages boolean := coalesce((p_permissions ->> 'can_manage_messages')::boolean, false);
  next_position integer;
begin
  if auth.uid() is null then raise exception 'Não autenticado'; end if;
  if not private.has_permission(p_server_id, auth.uid(), 'can_manage_roles') then
    raise exception 'Sem permissão para gerenciar cargos';
  end if;
  if not private.can_grant_permissions(
    p_server_id, auth.uid(), manage_server, manage_roles, manage_channels, kick_members, manage_messages
  ) then raise exception 'Você não pode conceder permissões acima das suas'; end if;
  select coalesce(max(r.position), 0) + 1 into next_position from public.roles r where r.server_id = p_server_id;
  insert into public.roles (
    server_id, name, color, position, can_manage_server, can_manage_roles,
    can_manage_channels, can_kick_members, can_manage_messages
  ) values (
    p_server_id, btrim(p_name), coalesce(nullif(p_color, ''), '#99aab5'), next_position,
    manage_server, manage_roles, manage_channels, kick_members, manage_messages
  ) returning * into result;
  return result;
end;
$$;

create or replace function public.update_role(
  p_role_id uuid,
  p_name text,
  p_color text,
  p_permissions jsonb default '{}'::jsonb
)
returns public.roles
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing public.roles;
  result public.roles;
  manage_server boolean := coalesce((p_permissions ->> 'can_manage_server')::boolean, false);
  manage_roles boolean := coalesce((p_permissions ->> 'can_manage_roles')::boolean, false);
  manage_channels boolean := coalesce((p_permissions ->> 'can_manage_channels')::boolean, false);
  kick_members boolean := coalesce((p_permissions ->> 'can_kick_members')::boolean, false);
  manage_messages boolean := coalesce((p_permissions ->> 'can_manage_messages')::boolean, false);
begin
  if auth.uid() is null then raise exception 'Não autenticado'; end if;
  select * into existing from public.roles where id = p_role_id;
  if existing.id is null then raise exception 'Cargo não encontrado'; end if;
  if not private.can_manage_role(p_role_id, auth.uid()) then
    raise exception 'Somente o dono pode editar este cargo administrativo';
  end if;
  if not private.can_grant_permissions(
    existing.server_id, auth.uid(), manage_server, manage_roles, manage_channels, kick_members, manage_messages
  ) then raise exception 'Você não pode conceder permissões acima das suas'; end if;
  update public.roles set
    name = case when is_default then name else btrim(p_name) end,
    color = coalesce(nullif(p_color, ''), color),
    can_manage_server = manage_server,
    can_manage_roles = manage_roles,
    can_manage_channels = manage_channels,
    can_kick_members = kick_members,
    can_manage_messages = manage_messages
  where id = p_role_id returning * into result;
  return result;
end;
$$;

create or replace function public.delete_role(p_role_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare existing public.roles;
begin
  if auth.uid() is null then raise exception 'Não autenticado'; end if;
  select * into existing from public.roles where id = p_role_id;
  if existing.id is null then raise exception 'Cargo não encontrado'; end if;
  if existing.is_default then raise exception 'O cargo @everyone não pode ser excluído'; end if;
  if not private.can_manage_role(p_role_id, auth.uid()) then
    raise exception 'Somente o dono pode excluir este cargo administrativo';
  end if;
  delete from public.roles where id = p_role_id;
  return true;
end;
$$;

create or replace function public.set_member_role(p_role_id uuid, p_member_id uuid, p_assign boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  role_row public.roles;
  member_row public.server_members;
begin
  if auth.uid() is null then raise exception 'Não autenticado'; end if;
  select * into role_row from public.roles where id = p_role_id;
  select * into member_row from public.server_members where id = p_member_id;
  if role_row.id is null or member_row.id is null or role_row.server_id <> member_row.server_id then
    raise exception 'Cargo ou membro inválido';
  end if;
  if role_row.is_default then raise exception 'O cargo @everyone é automático'; end if;
  if not private.can_manage_role(p_role_id, auth.uid()) then
    raise exception 'Somente o dono pode atribuir este cargo administrativo';
  end if;
  if not private.is_server_owner(role_row.server_id, auth.uid())
     and (member_row.user_id = auth.uid() or private.is_server_owner(role_row.server_id, member_row.user_id)) then
    raise exception 'Você não pode alterar os próprios cargos ou os do dono';
  end if;
  if p_assign then
    insert into public.member_roles (member_id, role_id)
    values (p_member_id, p_role_id) on conflict do nothing;
  else
    delete from public.member_roles where member_id = p_member_id and role_id = p_role_id;
  end if;
  return true;
end;
$$;

-- Enable RLS before granting access through the Data API.
alter table public.profiles enable row level security;
alter table public.servers enable row level security;
alter table public.channels enable row level security;
alter table public.roles enable row level security;
alter table public.server_members enable row level security;
alter table public.member_roles enable row level security;
alter table public.messages enable row level security;

create policy profiles_read_authenticated on public.profiles
for select to authenticated using (true);
create policy profiles_update_own on public.profiles
for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy servers_read_members on public.servers
for select to authenticated using (private.is_server_member(id, (select auth.uid())));
create policy servers_update_managers on public.servers
for update to authenticated
using (private.has_permission(id, (select auth.uid()), 'can_manage_server'))
with check (private.has_permission(id, (select auth.uid()), 'can_manage_server'));
create policy servers_delete_owner on public.servers
for delete to authenticated using (private.is_server_owner(id, (select auth.uid())));

create policy channels_read_members on public.channels
for select to authenticated using (private.is_server_member(server_id, (select auth.uid())));
create policy channels_insert_managers on public.channels
for insert to authenticated with check (private.has_permission(server_id, (select auth.uid()), 'can_manage_channels'));
create policy channels_update_managers on public.channels
for update to authenticated
using (private.has_permission(server_id, (select auth.uid()), 'can_manage_channels'))
with check (private.has_permission(server_id, (select auth.uid()), 'can_manage_channels'));
create policy channels_delete_managers on public.channels
for delete to authenticated using (private.has_permission(server_id, (select auth.uid()), 'can_manage_channels'));

create policy roles_read_members on public.roles
for select to authenticated using (private.is_server_member(server_id, (select auth.uid())));

create policy members_read_members on public.server_members
for select to authenticated using (private.is_server_member(server_id, (select auth.uid())));
create policy members_delete_self_or_moderator on public.server_members
for delete to authenticated using (
  (user_id = (select auth.uid()) and not private.is_server_owner(server_id, (select auth.uid())))
  or (
    user_id <> (select auth.uid())
    and not private.is_server_owner(server_id, user_id)
    and private.has_permission(server_id, (select auth.uid()), 'can_kick_members')
  )
);

create policy member_roles_read_members on public.member_roles
for select to authenticated using (
  exists (
    select 1 from public.server_members sm
    where sm.id = member_id and private.is_server_member(sm.server_id, (select auth.uid()))
  )
);

create policy messages_read_members on public.messages
for select to authenticated using (
  private.is_server_member(private.channel_server_id(channel_id), (select auth.uid()))
);
create policy messages_insert_members on public.messages
for insert to authenticated with check (
  user_id = (select auth.uid())
  and private.is_server_member(private.channel_server_id(channel_id), (select auth.uid()))
);
create policy messages_delete_author_or_moderator on public.messages
for delete to authenticated using (
  user_id = (select auth.uid())
  or private.has_permission(private.channel_server_id(channel_id), (select auth.uid()), 'can_manage_messages')
);

-- Explicit Data API privileges (new projects no longer auto-grant table access).
grant usage on schema public, private to authenticated;
grant select, update on public.profiles to authenticated;
grant select, update, delete on public.servers to authenticated;
grant select, insert, update, delete on public.channels to authenticated;
grant select on public.roles to authenticated;
grant select, delete on public.server_members to authenticated;
grant select on public.member_roles to authenticated;
grant select, insert, delete on public.messages to authenticated;

revoke all on all functions in schema private from public, anon;
grant execute on function private.is_server_member(uuid, uuid) to authenticated;
grant execute on function private.is_server_owner(uuid, uuid) to authenticated;
grant execute on function private.has_permission(uuid, uuid, text) to authenticated;
grant execute on function private.can_grant_permissions(uuid, uuid, boolean, boolean, boolean, boolean, boolean) to authenticated;
grant execute on function private.can_manage_role(uuid, uuid) to authenticated;
grant execute on function private.channel_server_id(uuid) to authenticated;
grant execute on function private.can_access_realtime_topic(text, uuid) to authenticated;

revoke all on function public.create_server(text) from public, anon;
revoke all on function public.handle_new_auth_user() from public, anon, authenticated;
revoke all on function public.join_server(text) from public, anon;
revoke all on function public.regenerate_invite(uuid) from public, anon;
revoke all on function public.get_my_permissions(uuid) from public, anon;
revoke all on function public.create_role(uuid, text, text, jsonb) from public, anon;
revoke all on function public.update_role(uuid, text, text, jsonb) from public, anon;
revoke all on function public.delete_role(uuid) from public, anon;
revoke all on function public.set_member_role(uuid, uuid, boolean) from public, anon;
do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    execute 'revoke all on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
end;
$$;
grant execute on function public.create_server(text) to authenticated;
grant execute on function public.join_server(text) to authenticated;
grant execute on function public.regenerate_invite(uuid) to authenticated;
grant execute on function public.get_my_permissions(uuid) to authenticated;
grant execute on function public.create_role(uuid, text, text, jsonb) to authenticated;
grant execute on function public.update_role(uuid, text, text, jsonb) to authenticated;
grant execute on function public.delete_role(uuid) to authenticated;
grant execute on function public.set_member_role(uuid, uuid, boolean) to authenticated;

-- Publicly readable avatars, but users may only write inside their own UUID folder.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 5242880, array['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy avatars_upload_own on storage.objects
for insert to authenticated with check (
  bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text
);
create policy avatars_update_own on storage.objects
for update to authenticated
using (bucket_id = 'avatars' and owner_id = (select auth.uid())::text)
with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy avatars_delete_own on storage.objects
for delete to authenticated using (bucket_id = 'avatars' and owner_id = (select auth.uid())::text);

-- Realtime private channels: only members of the channel's server can listen/send.
create policy janjafdp_realtime_receive on realtime.messages
for select to authenticated using (
  private.can_access_realtime_topic(realtime.topic(), (select auth.uid()))
);
create policy janjafdp_realtime_send on realtime.messages
for insert to authenticated with check (
  private.can_access_realtime_topic(realtime.topic(), (select auth.uid()))
);

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'messages'
  ) then
    alter publication supabase_realtime add table public.messages;
  end if;
end;
$$;
