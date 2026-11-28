const es = {
  elapsed: (time: string) => `Tiempo desde la aceptación ${time}`,
  kitchenReady: (time: string) => `Cocina lista, bebidas pendientes ${time}`,
  barReady: (time: string) => `Bebidas listas, comida pendiente ${time}`,
  timeToReady: (time: string) => `Tiempo hasta listo ${time}`,
  handoffGap: (time: string) => `Diferencia entre cocina y bar ${time}`,
};

const en: typeof es = {
  elapsed: time => `Time since acceptance ${time}`,
  kitchenReady: time => `Kitchen ready, drinks pending ${time}`,
  barReady: time => `Drinks ready, food pending ${time}`,
  timeToReady: time => `Time to ready ${time}`,
  handoffGap: time => `Kitchen and bar handoff gap ${time}`,
};

export const ticketTiming = { es, en };
