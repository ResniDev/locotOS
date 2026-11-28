alter table locotos.purchase_proposals
    add column if not exists created_at timestamptz not null default clock_timestamp();

create table locotos.supplier_dispatches (
    proposal_id text not null references locotos.purchase_proposals (id),
    supplier_id text not null references locotos.suppliers (id),
    sent_at timestamptz not null,
    primary key (proposal_id, supplier_id)
);

create index supplier_dispatches_supplier_idx on locotos.supplier_dispatches (supplier_id);
revoke all on locotos.supplier_dispatches from public, anon, authenticated, service_role;
grant select, insert, delete on locotos.supplier_dispatches to locotos_server;
alter table locotos.supplier_dispatches enable row level security;
create policy server_access on locotos.supplier_dispatches to locotos_server using (true) with check (true);
