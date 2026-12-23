import { expect, test } from "bun:test";
import {
  camelizeKeys,
  inheritedDiscriminator,
  type Model,
} from "../../src/core/camelize.ts";

test("request subtype discriminator is inherited through named models", () => {
  const keys = {
    complexTypes: { config: "module:Item" },
    models: {
      module: {
        Base: {
          attributes: [],
          discriminator: {
            field: "kind",
            values: { SPECIAL: "Special" },
            fallback: "Base",
          },
        },
        Middle: { attributes: [], discriminator: "Base" },
        Item: { attributes: [], discriminator: "Middle" },
        Special: {
          attributes: [
            ["kind", "str", "kind"],
            ["special_value", "str", "specialValue"],
          ] as [string, string, string][],
        },
      },
    },
  };
  expect(
    camelizeKeys(keys, { kind: "SPECIAL", special_value: "yes" }, "config"),
  ).toEqual({ kind: "SPECIAL", specialValue: "yes" });
  expect(() => camelizeKeys(keys, { special_value: "yes" }, "config")).toThrow(
    "kind",
  );
});

test("inheritedDiscriminator returns early without walking models when discriminator is not a string", () => {
  let lookups = 0;
  const models = new Proxy<Record<string, Model>>(
    {
      CycleA: { attributes: [], discriminator: "CycleB" },
      CycleB: { attributes: [], discriminator: "CycleA" },
    },
    {
      get(target, prop, receiver) {
        lookups++;
        return Reflect.get(target, prop, receiver);
      },
    },
  );

  expect(inheritedDiscriminator(models, { attributes: [] })).toBeUndefined();
  expect(lookups).toBe(0);

  const direct = {
    field: "type",
    values: { A: "SubA" },
    fallback: "Base",
  };
  expect(
    inheritedDiscriminator(models, { attributes: [], discriminator: direct }),
  ).toBe(direct);
  expect(lookups).toBe(0);

  expect(
    inheritedDiscriminator(models, { attributes: [], discriminator: "CycleA" }),
  ).toBeUndefined();
  expect(lookups).toBe(2);
});
