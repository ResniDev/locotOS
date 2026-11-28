import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { collectExamples, endpoints } from "./examples.js";

test("every endpoint example matches the contract, and the committed files are current", async () => {
  const examples = await collectExamples();
  expect(Object.keys(examples).sort()).toEqual(Object.keys(endpoints).sort());
  for (const [name,{ request,response }] of Object.entries(endpoints)) {
    const example = examples[name];
    if (request) expect(request.safeParse(example.request).error?.issues,`${name} request`).toBeUndefined();
    expect(response.safeParse(example.response).error?.issues,`${name} response`).toBeUndefined();
    const committed = JSON.parse(readFileSync(new URL(`../shared/examples/api/${name}.json`,import.meta.url),"utf8"));
    // Timestamps and generated IDs change on every run; compare the shape and every other value.
    const stable = (value:unknown) => JSON.parse(JSON.stringify(value)
      .replace(/"\d{4}-\d{2}-\d{2}T[\d:.]+Z"/g,'"<timestamp>"')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,"<uuid>"));
    expect(stable(committed),`${name} is stale: run npm run examples`).toEqual(stable(example));
  }
});
