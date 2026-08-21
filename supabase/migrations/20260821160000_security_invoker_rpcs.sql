-- Let RLS enforce normal mutations. Only joining by an invite (which must read
-- a server before membership exists) keeps a private SECURITY DEFINER core.

create policy servers_insert_self on public.servers
for insert to authenticated
with check (owner_id = (select auth.uid()));
grant insert on public.servers to authenticated;

create or replace function private.protect_role_identity()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.server_id <> old.server_id or new.is_default <> old.is_default then
    raise exception 'A identidade do cargo não pode ser alterada';
  end if;
  return new;
end;
$$;

create trigger roles_protect_identity before update on public.roles
for each row execute function private.protect_role_identity();

create policy roles_insert_managers on public.roles
for insert to authenticated with check (
  private.has_permission(server_id, (select auth.uid()), 'can_manage_roles')
  and private.can_grant_permissions(
    server_id,
    (select auth.uid()),
    can_manage_server,
    can_manage_roles,
    can_manage_channels,
    can_kick_members,
    can_manage_messages
  )
  and not is_default
);

create policy roles_update_managers on public.roles
for update to authenticated
using (private.can_manage_role(id, (select auth.uid())))
with check (
  private.can_grant_permissions(
    server_id,
    (select auth.uid()),
    can_manage_server,
    can_manage_roles,
    can_manage_channels,
    can_kick_members,
    can_manage_messages
  )
);

create policy roles_delete_managers on public.roles
for delete to authenticated using (
  not is_default and private.can_manage_role(id, (select auth.uid()))
);
grant insert, update, delete on public.roles to authenticated;

create or replace function private.can_set_member_role(
  p_role_id uuid,
  p_member_id uuid,
  p_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.roles r
    join public.server_members sm on sm.server_id = r.server_id
    where r.id = p_role_id
      and sm.id = p_member_id
      and not r.is_default
      and private.can_manage_role(r.id, p_user_id)
      and (
        private.is_server_owner(r.server_id, p_user_id)
        or (
          sm.user_id <> p_user_id
          and not private.is_server_owner(r.server_id, sm.user_id)
        )
      )
  );
$$;

revoke all on function private.can_set_member_role(uuid, uuid, uuid) from public, anon;
grant execute on function private.can_set_member_role(uuid, uuid, uuid) to authenticated;

create policy member_roles_insert_managers on public.member_roles
for insert to authenticated with check (
  private.can_set_member_role(role_id, member_id, (select auth.uid()))
);
create policy member_roles_delete_managers on public.member_roles
for delete to authenticated using (
  private.can_set_member_role(role_id, member_id, (select auth.uid()))
);
grant insert, delete on public.member_roles to authenticated;

alter function public.create_server(text) security invoker;
alter function public.regenerate_invite(uuid) security invoker;
alter function public.get_my_permissions(uuid) security invoker;
alter function public.create_role(uuid, text, text, jsonb) security invoker;
alter function public.update_role(uuid, text, text, jsonb) security invoker;
alter function public.delete_role(uuid) security invoker;
alter function public.set_member_role(uuid, uuid, boolean) security invoker;

create or replace function private.join_server_impl(p_invite_code text, p_user_id uuid)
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
  if p_user_id is null or p_user_id <> auth.uid() then raise exception 'Não autenticado'; end if;
  select s.id into server_uuid from public.servers s where s.invite_code = btrim(p_invite_code);
  if server_uuid is null then raise exception 'Convite inválido ou expirado'; end if;

  select exists (
    select 1 from public.server_members sm
    where sm.server_id = server_uuid and sm.user_id = p_user_id
  ) into already_joined;

  if not already_joined then
    insert into public.server_members (server_id, user_id)
    values (server_uuid, p_user_id) returning id into member_uuid;
    select r.id into everyone_uuid from public.roles r
    where r.server_id = server_uuid and r.is_default limit 1;
    if everyone_uuid is not null then
      insert into public.member_roles (member_id, role_id) values (member_uuid, everyone_uuid);
    end if;
  end if;

  return jsonb_build_object('server_id', server_uuid, 'already_member', already_joined);
end;
$$;

revoke all on function private.join_server_impl(text, uuid) from public, anon;
grant execute on function private.join_server_impl(text, uuid) to authenticated;

create or replace function public.join_server(p_invite_code text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Não autenticado'; end if;
  return private.join_server_impl(p_invite_code, auth.uid());
end;
$$;

revoke all on function public.join_server(text) from public, anon;
grant execute on function public.join_server(text) to authenticated;
