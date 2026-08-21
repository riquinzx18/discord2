-- INSERT ... RETURNING is evaluated before the AFTER trigger creates the owner
-- membership, so the owner must be able to read that one new server row.
drop policy if exists servers_read_members on public.servers;
create policy servers_read_members on public.servers
for select to authenticated using (
  owner_id = (select auth.uid())
  or private.is_server_member(id, (select auth.uid()))
);
