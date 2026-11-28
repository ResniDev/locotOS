export const suppliers = [
  "Frigorífico del Valle", "Abarrotes Central", "Agrícola Quillacollo", "Avícola Tunari",
  "Panadería La Espiga", "Frutas del Trópico", "Embotelladora Boliviana", "EcoEmpaques SRL",
].map((name, index) => ({ id: organizerId("PROV", index + 1), name }));

function organizerId(prefix: string, number: number) {
  return `${prefix}-${String(number).padStart(2, "0")}`;
}

const catalog = [
  ["Carne de res", "g", 1, 48000, 2500, 1500],
  ["Arroz blanco", "g", 2, 8000, 5000, 2000],
  ["Papa blanca", "g", 3, 6000, 6000, 2500],
  ["Huevo fresco", "unid", 4, 900000, 60, 24],
  ["Pan molido", "g", 5, 14000, 2000, 800],
  ["Pan marraqueta", "unid", 5, 1200000, 30, 12],
  ["Tomate fresco", "g", 3, 8000, 2500, 1000],
  ["Cebolla roja", "g", 3, 7000, 2000, 800],
  ["Locoto fresco", "g", 3, 15000, 600, 200],
  ["Aceite vegetal", "ml", 2, 16000, 4000, 1500],
  ["Naranja fresca", "g", 6, 7200, 3500, 2000],
  ["Soda 500 ml", "unid", 7, 4500000, 48, 20],
  ["Envase desechable", "unid", 8, 800000, 100, 30],
] as const;
export const supplies = catalog.map(([name, unit, supplier, unitCost, opening, minimum], index) => ({
  id: organizerId("INS", index + 1), name, unit, supplierId: organizerId("PROV", supplier), unitCost, opening, minimum,
}));
export const packagingId = organizerId("INS", 13);
const menu = [
  ["Silpancho Clásico Cochabambino", 28, [140,120,180,1,30,0,50,30,10,35]],
  ["Silpancho Especial", 35, [200,120,180,2,40,0,50,30,10,40]],
  ["Trancapecho", 22, [110,60,80,1,25,1,30,20,5,25]],
  ["Jugo de Naranja Natural (400 ml)", 10, [0,0,0,0,0,0,0,0,0,0,500]],
  ["Soda Personal (500 ml)", 8, [0,0,0,0,0,0,0,0,0,0,0,1]],
] as const;
export const products = menu.map(([name, price, quantities], index) => ({
  id: organizerId("PROD", index + 1), name, price: price * 1_000_000,
  station: index < 3 ? "kitchen" as const : "bar" as const,
  recipe: Array.from(quantities).flatMap((qty, i) => qty ? [{ supplyId: supplies[i].id, qty }] : []),
}));
export const priceHistory = [
  [1,1,"06",46000],[2,1,"13",48000],[3,1,"20",48000],
  [5,3,"10",5500],[6,3,"20",6000],[7,4,"12",850000],[8,4,"22",900000],
  [9,10,"15",16000],[10,11,"15",7200],
].map(([id, supply, day, cost]) => ({
  id: organizerId("PH", Number(id)), supplyId: organizerId("INS", Number(supply)),
  date: "2026-11-" + day, unitCost: Number(cost),
}));
export const historicalOrders = [
  { id: "PED-098", number: 98, at: "2026-11-27T13:10:00-04:00", mode: "table", table: 2, lines: [{productId:"PROD-01",qty:2,price:28000000},{productId:"PROD-04",qty:2,price:10000000}] },
  { id: "PED-099", number: 99, at: "2026-11-27T13:25:00-04:00", mode: "takeaway", lines: [{productId:"PROD-02",qty:2,price:35000000}] },
  { id: "PED-100", number: 100, at: "2026-11-27T13:40:00-04:00", mode: "table", table: 4, lines: [{productId:"PROD-03",qty:3,price:22000000}] },
].map(order => ({ ...order, status: "delivered" as const }));
export const historicalWaste = [[7,250],[8,180],[10,350],[4,2],[11,400],[1,180]].map(([supply, qty], index) => ({
  id: organizerId("MER", index + 1), date: "2026-11-" + (22 + index), supplyId: organizerId("INS", supply), qty,
}));
export const aliases = { filete: "INS-01", carne: "INS-01", frigorifico: "PROV-01" };
