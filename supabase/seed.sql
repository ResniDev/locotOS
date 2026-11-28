-- Opening data from shared/seed.ts. The historical records do not create stock movements.
-- Apply as the migration owner to a fresh schema. A second run leaves existing data unchanged.
do $seed$
begin
    insert into locotos.app_state (id, version) values (1, 0) on conflict (id) do nothing;
    if not found then
        return;
    end if;

    insert into locotos.suppliers (id, name) values
        ('PROV-01', 'Frigorífico del Valle'),
        ('PROV-02', 'Abarrotes Central'),
        ('PROV-03', 'Agrícola Quillacollo'),
        ('PROV-04', 'Avícola Tunari'),
        ('PROV-05', 'Panadería La Espiga'),
        ('PROV-06', 'Frutas del Trópico'),
        ('PROV-07', 'Embotelladora Boliviana'),
        ('PROV-08', 'EcoEmpaques SRL');

    insert into locotos.supplies (id, name, unit, minimum, supplier_id) values
        ('INS-01', 'Carne de res', 'g', 1500, 'PROV-01'),
        ('INS-02', 'Arroz blanco', 'g', 2000, 'PROV-02'),
        ('INS-03', 'Papa blanca', 'g', 2500, 'PROV-03'),
        ('INS-04', 'Huevo fresco', 'unid', 24, 'PROV-04'),
        ('INS-05', 'Pan molido', 'g', 800, 'PROV-05'),
        ('INS-06', 'Pan marraqueta', 'unid', 12, 'PROV-05'),
        ('INS-07', 'Tomate fresco', 'g', 1000, 'PROV-03'),
        ('INS-08', 'Cebolla roja', 'g', 800, 'PROV-03'),
        ('INS-09', 'Locoto fresco', 'g', 200, 'PROV-03'),
        ('INS-10', 'Aceite vegetal', 'ml', 1500, 'PROV-02'),
        ('INS-11', 'Naranja fresca', 'g', 2000, 'PROV-06'),
        ('INS-12', 'Soda 500 ml', 'unid', 20, 'PROV-07'),
        ('INS-13', 'Envase desechable', 'unid', 30, 'PROV-08');

    insert into locotos.inventory_snapshot (supply_id, qty) values
        ('INS-01', 2500),
        ('INS-02', 5000),
        ('INS-03', 6000),
        ('INS-04', 60),
        ('INS-05', 2000),
        ('INS-06', 30),
        ('INS-07', 2500),
        ('INS-08', 2000),
        ('INS-09', 600),
        ('INS-10', 4000),
        ('INS-11', 3500),
        ('INS-12', 48),
        ('INS-13', 100);

    insert into locotos.quotes (id, supply_id, supplier_id, price, unit, unit_cost, effective_at, source) values
        ('PH-01', 'INS-01', 'PROV-01', '0.046', 'Bs/g', 46000, '2026-11-06', 'seed'),
        ('PH-02', 'INS-01', 'PROV-01', '0.048', 'Bs/g', 48000, '2026-11-13', 'seed'),
        ('PH-03', 'INS-01', 'PROV-01', '0.048', 'Bs/g', 48000, '2026-11-20', 'seed'),
        ('OPEN-INS-02', 'INS-02', 'PROV-02', '0.008', 'Bs/g', 8000, '2026-11-28', 'seed'),
        ('PH-05', 'INS-03', 'PROV-03', '0.0055', 'Bs/g', 5500, '2026-11-10', 'seed'),
        ('PH-06', 'INS-03', 'PROV-03', '0.006', 'Bs/g', 6000, '2026-11-20', 'seed'),
        ('PH-07', 'INS-04', 'PROV-04', '0.85', 'Bs/unid', 850000, '2026-11-12', 'seed'),
        ('PH-08', 'INS-04', 'PROV-04', '0.9', 'Bs/unid', 900000, '2026-11-22', 'seed'),
        ('OPEN-INS-05', 'INS-05', 'PROV-05', '0.014', 'Bs/g', 14000, '2026-11-28', 'seed'),
        ('OPEN-INS-06', 'INS-06', 'PROV-05', '1.2', 'Bs/unid', 1200000, '2026-11-28', 'seed'),
        ('OPEN-INS-07', 'INS-07', 'PROV-03', '0.008', 'Bs/g', 8000, '2026-11-28', 'seed'),
        ('OPEN-INS-08', 'INS-08', 'PROV-03', '0.007', 'Bs/g', 7000, '2026-11-28', 'seed'),
        ('OPEN-INS-09', 'INS-09', 'PROV-03', '0.015', 'Bs/g', 15000, '2026-11-28', 'seed'),
        ('PH-09', 'INS-10', 'PROV-02', '0.016', 'Bs/ml', 16000, '2026-11-15', 'seed'),
        ('PH-10', 'INS-11', 'PROV-06', '0.0072', 'Bs/g', 7200, '2026-11-15', 'seed'),
        ('OPEN-INS-12', 'INS-12', 'PROV-07', '4.5', 'Bs/unid', 4500000, '2026-11-28', 'seed'),
        ('OPEN-INS-13', 'INS-13', 'PROV-08', '0.8', 'Bs/unid', 800000, '2026-11-28', 'seed');

    insert into locotos.products (id, name, price, station) values
        ('PROD-01', 'Silpancho Clásico Cochabambino', 28000000, 'kitchen'),
        ('PROD-02', 'Silpancho Especial', 35000000, 'kitchen'),
        ('PROD-03', 'Trancapecho', 22000000, 'kitchen'),
        ('PROD-04', 'Jugo de Naranja Natural (400 ml)', 10000000, 'bar'),
        ('PROD-05', 'Soda Personal (500 ml)', 8000000, 'bar');

    insert into locotos.recipe_lines (product_id, supply_id, qty) values
        ('PROD-01', 'INS-01', 140),
        ('PROD-01', 'INS-02', 120),
        ('PROD-01', 'INS-03', 180),
        ('PROD-01', 'INS-04', 1),
        ('PROD-01', 'INS-05', 30),
        ('PROD-01', 'INS-07', 50),
        ('PROD-01', 'INS-08', 30),
        ('PROD-01', 'INS-09', 10),
        ('PROD-01', 'INS-10', 35),
        ('PROD-02', 'INS-01', 200),
        ('PROD-02', 'INS-02', 120),
        ('PROD-02', 'INS-03', 180),
        ('PROD-02', 'INS-04', 2),
        ('PROD-02', 'INS-05', 40),
        ('PROD-02', 'INS-07', 50),
        ('PROD-02', 'INS-08', 30),
        ('PROD-02', 'INS-09', 10),
        ('PROD-02', 'INS-10', 40),
        ('PROD-03', 'INS-01', 110),
        ('PROD-03', 'INS-02', 60),
        ('PROD-03', 'INS-03', 80),
        ('PROD-03', 'INS-04', 1),
        ('PROD-03', 'INS-05', 25),
        ('PROD-03', 'INS-06', 1),
        ('PROD-03', 'INS-07', 30),
        ('PROD-03', 'INS-08', 20),
        ('PROD-03', 'INS-09', 5),
        ('PROD-03', 'INS-10', 25),
        ('PROD-04', 'INS-11', 500),
        ('PROD-05', 'INS-12', 1);

    insert into locotos.historical_orders (id, data) values
        ('PED-098', '{"id":"PED-098","number":98,"at":"2026-11-27T13:10:00-04:00","mode":"table","table":2,"lines":[{"productId":"PROD-01","qty":2,"price":28000000},{"productId":"PROD-04","qty":2,"price":10000000}],"status":"delivered"}'),
        ('PED-099', '{"id":"PED-099","number":99,"at":"2026-11-27T13:25:00-04:00","mode":"takeaway","lines":[{"productId":"PROD-02","qty":2,"price":35000000}],"status":"delivered"}'),
        ('PED-100', '{"id":"PED-100","number":100,"at":"2026-11-27T13:40:00-04:00","mode":"table","table":4,"lines":[{"productId":"PROD-03","qty":3,"price":22000000}],"status":"delivered"}');

    insert into locotos.historical_waste (id, data) values
        ('MER-01', '{"id":"MER-01","date":"2026-11-22","supplyId":"INS-07","qty":250}'),
        ('MER-02', '{"id":"MER-02","date":"2026-11-23","supplyId":"INS-08","qty":180}'),
        ('MER-03', '{"id":"MER-03","date":"2026-11-24","supplyId":"INS-10","qty":350}'),
        ('MER-04', '{"id":"MER-04","date":"2026-11-25","supplyId":"INS-04","qty":2}'),
        ('MER-05', '{"id":"MER-05","date":"2026-11-26","supplyId":"INS-11","qty":400}'),
        ('MER-06', '{"id":"MER-06","date":"2026-11-27","supplyId":"INS-01","qty":180}');
end;
$seed$;
