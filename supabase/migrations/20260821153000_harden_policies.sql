-- Follow-up for the already-provisioned project: cache auth.uid() once per
-- statement, cover foreign keys with indexes and close a platform event trigger.

create index if not exists messages_user_idx on public.messages (user_id);
create index if not exists servers_owner_idx on public.servers (owner_id);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
for update to authenticated
using (id = (select auth.uid()))
with check (id = (select auth.uid()));

drop policy if exists servers_read_members on public.servers;
create policy servers_read_members on public.servers
for select to authenticated using (private.is_server_member(id, (select auth.uid())));
drop policy if exists servers_update_managers on public.servers;
create policy servers_update_managers on public.servers
for update to authenticated
using (private.has_permission(id, (select auth.uid()), 'can_manage_server'))
with check (private.has_permission(id, (select auth.uid()), 'can_manage_server'));
drop policy if exists servers_delete_owner on public.servers;
create policy servers_delete_owner on public.servers
for delete to authenticated using (private.is_server_owner(id, (select auth.uid())));

drop policy if exists channels_read_members on public.channels;
create policy channels_read_members on public.channels
for select to authenticated using (private.is_server_member(server_id, (select auth.uid())));
drop policy if exists channels_insert_managers on public.channels;
create policy channels_insert_managers on public.channels
for insert to authenticated
with check (private.has_permission(server_id, (select auth.uid()), 'can_manage_channels'));
drop policy if exists channels_update_managers on public.channels;
create policy channels_update_managers on public.channels
for update to authenticated
using (private.has_permission(server_id, (select auth.uid()), 'can_manage_channels'))
with check (private.has_permission(server_id, (select auth.uid()), 'can_manage_channels'));
drop policy if exists channels_delete_managers on public.channels;
create policy channels_delete_managers on public.channels
for delete to authenticated using (private.has_permission(server_id, (select auth.uid()), 'can_manage_channels'));

drop policy if exists roles_read_members on public.roles;
create policy roles_read_members on public.roles
for select to authenticated using (private.is_server_member(server_id, (select auth.uid())));

drop policy if exists members_read_members on public.server_members;
create policy members_read_members on public.server_members
for select to authenticated using (private.is_server_member(server_id, (select auth.uid())));
drop policy if exists members_delete_self_or_moderator on public.server_members;
create policy members_delete_self_or_moderator on public.server_members
for delete to authenticated using (
  (user_id = (select auth.uid()) and not private.is_server_owner(server_id, (select auth.uid())))
  or (
    user_id <> (select auth.uid())
    and not private.is_server_owner(server_id, user_id)
    and private.has_permission(server_id, (select auth.uid()), 'can_kick_members')
  )
);

drop policy if exists member_roles_read_members on public.member_roles;
create policy member_roles_read_members on public.member_roles
for select to authenticated using (
  exists (
    select 1 from public.server_members sm
    where sm.id = member_id
      and private.is_server_member(sm.server_id, (select auth.uid()))
  )
);

drop policy if exists messages_read_members on public.messages;
create policy messages_read_members on public.messages
for select to authenticated using (
  private.is_server_member(private.channel_server_id(channel_id), (select auth.uid()))
);
drop policy if exists messages_insert_members on public.messages;
create policy messages_insert_members on public.messages
for insert to authenticated with check (
  user_id = (select auth.uid())
  and private.is_server_member(private.channel_server_id(channel_id), (select auth.uid()))
);
drop policy if exists messages_delete_author_or_moderator on public.messages;
create policy messages_delete_author_or_moderator on public.messages
for delete to authenticated using (
  user_id = (select auth.uid())
  or private.has_permission(private.channel_server_id(channel_id), (select auth.uid()), 'can_manage_messages')
);

drop policy if exists avatars_upload_own on storage.objects;
create policy avatars_upload_own on storage.objects
for insert to authenticated with check (
  bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text
);
drop policy if exists avatars_update_own on storage.objects;
create policy avatars_update_own on storage.objects
for update to authenticated
using (bucket_id = 'avatars' and owner_id = (select auth.uid())::text)
with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists avatars_delete_own on storage.objects;
create policy avatars_delete_own on storage.objects
for delete to authenticated using (
  bucket_id = 'avatars' and owner_id = (select auth.uid())::text
);

drop policy if exists janjafdp_realtime_receive on realtime.messages;
create policy janjafdp_realtime_receive on realtime.messages
for select to authenticated using (
  private.can_access_realtime_topic(realtime.topic(), (select auth.uid()))
);
drop policy if exists janjafdp_realtime_send on realtime.messages;
create policy janjafdp_realtime_send on realtime.messages
for insert to authenticated with check (
  private.can_access_realtime_topic(realtime.topic(), (select auth.uid()))
);

do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    execute 'revoke all on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
end;
$$;
