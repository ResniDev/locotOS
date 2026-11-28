create schema locotos;

-- The Hono server authenticates demo PINs and authorizes operator actions.
-- Provision the server's database login separately and grant it locotos_server.
create role locotos_server nologin;

create table locotos.app_state (
    id integer primary key check (id = 1),
    version bigint not null check (version >= 0)
);

create table locotos.suppliers (
    id text primary key,
    name text not null
);

create table locotos.supplies (
    id text primary key,
    name text not null,
    unit text not null check (unit in ('g', 'ml', 'unid')),
    minimum integer not null check (minimum >= 0),
    supplier_id text not null references locotos.suppliers (id)
);

create table locotos.products (
    id text primary key,
    name text not null,
    price bigint not null check (price >= 0),
    station text not null check (station in ('kitchen', 'bar'))
);

create table locotos.recipe_lines (
    product_id text references locotos.products (id),
    supply_id text references locotos.supplies (id),
    qty integer not null check (qty > 0),
    primary key (product_id, supply_id)
);

-- On hand equals opening quantity plus the sum of live stock movements.
create table locotos.inventory_snapshot (
    supply_id text primary key references locotos.supplies (id),
    qty bigint not null check (qty >= 0)
);

create table locotos.quotes (
    id text primary key,
    supply_id text not null references locotos.supplies (id),
    supplier_id text not null references locotos.suppliers (id),
    price text not null,
    unit text not null check (unit in ('Bs/kg', 'Bs/g', 'Bs/L', 'Bs/ml', 'Bs/unid')),
    unit_cost bigint not null check (unit_cost >= 0),
    effective_at date not null,
    source text not null check (source in ('seed', 'manual', 'assistant')),
    raw_text text,
    -- Break ties between effective dates in insertion order.
    quote_order bigint generated always as identity unique
);

create table locotos.sales (
    number bigint generated always as identity (start with 101) primary key,
    idempotency_key text not null unique,
    request_hash text not null,
    mode text not null check (mode in ('table', 'takeaway')),
    table_number integer,
    total bigint not null check (total >= 0),
    cost bigint not null check (cost >= 0),
    state_version bigint not null check (state_version >= 0),
    at timestamptz not null,
    delivered_at timestamptz,
    check (
        (mode = 'table' and table_number is not null and table_number between 1 and 20)
        or (mode = 'takeaway' and table_number is null)
    )
);

create table locotos.sale_lines (
    id bigint generated always as identity primary key,
    sale_number bigint not null references locotos.sales (number),
    product_id text not null references locotos.products (id),
    qty integer not null check (qty > 0),
    price bigint not null check (price >= 0),
    cost bigint not null check (cost >= 0)
);

create table locotos.tickets (
    id bigint generated always as identity primary key,
    sale_number bigint not null references locotos.sales (number),
    station text not null check (station in ('kitchen', 'bar')),
    status text not null check (status in ('pending', 'in_preparation', 'ready')),
    pending_at timestamptz not null,
    in_preparation_at timestamptz,
    ready_at timestamptz,
    unique (sale_number, station)
);

create table locotos.stock_movements (
    id bigint generated always as identity primary key,
    supply_id text not null references locotos.supplies (id),
    delta bigint not null check (delta <> 0),
    kind text not null check (kind in ('sale', 'receipt', 'waste', 'adjustment')),
    ref_type text not null,
    ref_id text not null,
    actor_role text not null check (actor_role in ('cashier', 'kitchen', 'bar', 'manager')),
    at timestamptz not null,
    check ((kind <> 'sale' or delta < 0) and (kind <> 'receipt' or delta > 0))
);

-- Historical rows are reference data independent of the opening snapshot.
create table locotos.historical_orders (
    id text primary key,
    data jsonb not null
);

create table locotos.historical_waste (
    id text primary key,
    data jsonb not null
);

create table locotos.purchase_proposals (
    id text primary key,
    state_version bigint not null check (state_version >= 0),
    method text not null check (method in ('form', 'assistant', 'assistant-local')),
    data jsonb not null,
    approved_at timestamptz,
    approved_by text check (approved_by = 'manager'),
    check ((approved_at is null) = (approved_by is null))
);

create table locotos.purchase_receipts (
    proposal_id text primary key references locotos.purchase_proposals (id),
    idempotency_key text not null unique,
    lines jsonb not null,
    at timestamptz not null
);

create table locotos.ai_runs (
    id bigint generated always as identity primary key,
    provider text not null,
    model text not null,
    input_tokens integer not null check (input_tokens >= 0),
    output_tokens integer not null check (output_tokens >= 0),
    latency integer not null check (latency >= 0),
    outcome text not null
);

create table locotos.demo_sessions (
    token_hash text primary key,
    role text not null check (role in ('cashier', 'kitchen', 'bar', 'manager')),
    expires_at timestamptz not null
);

create index supplies_supplier_idx on locotos.supplies (supplier_id);
create index recipe_lines_supply_idx on locotos.recipe_lines (supply_id);
create index quotes_supply_effective_idx on locotos.quotes (supply_id, effective_at desc, quote_order desc);
create index quotes_supplier_idx on locotos.quotes (supplier_id);
create index sale_lines_sale_idx on locotos.sale_lines (sale_number);
create index sale_lines_product_idx on locotos.sale_lines (product_id);
create index tickets_station_idx on locotos.tickets (station, id);
create index stock_movements_supply_idx on locotos.stock_movements (supply_id, id);
create index demo_sessions_expiry_idx on locotos.demo_sessions (expires_at);

revoke all on schema locotos from public, anon, authenticated, service_role;
revoke all on all tables in schema locotos from public, anon, authenticated, service_role;
revoke all on all sequences in schema locotos from public, anon, authenticated, service_role;

grant usage on schema locotos to locotos_server;
grant select on all tables in schema locotos to locotos_server;
grant usage on all sequences in schema locotos to locotos_server;

grant insert on
    locotos.quotes, locotos.sales, locotos.sale_lines, locotos.tickets,
    locotos.stock_movements, locotos.purchase_proposals, locotos.purchase_receipts,
    locotos.ai_runs, locotos.demo_sessions
to locotos_server;

grant update (version) on locotos.app_state to locotos_server;
grant update (delivered_at) on locotos.sales to locotos_server;
grant update (status, in_preparation_at, ready_at) on locotos.tickets to locotos_server;
grant update (state_version, data, approved_at, approved_by) on locotos.purchase_proposals to locotos_server;
grant delete on locotos.demo_sessions to locotos_server;

-- The private schema contains only server tables. Table grants above determine
-- which operations the backend may perform under this row policy.
do $$
declare
    table_name text;
begin
    for table_name in
        select tablename from pg_catalog.pg_tables where schemaname = 'locotos'
    loop
        execute format('alter table locotos.%I enable row level security', table_name);
        execute format(
            'create policy server_access on locotos.%I to locotos_server using (true) with check (true)',
            table_name
        );
    end loop;
end;
$$;
