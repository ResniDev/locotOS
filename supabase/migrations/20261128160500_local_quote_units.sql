-- Quotes may now be recorded in arroba or libra; the server converts them to grams after the manager confirms.
alter table locotos.quotes drop constraint quotes_unit_check;
alter table locotos.quotes add constraint quotes_unit_check
    check (unit in ('Bs/kg', 'Bs/g', 'Bs/L', 'Bs/ml', 'Bs/unid', 'Bs/arroba', 'Bs/libra'));
