// Negative type fixtures: the only place an expected-error directive is
// permitted (see scripts/suppressions.ts). This file is part of the
// tsconfig program, so `bun check` verifies each diagnostic is real; a
// stale expectation fails with TS2578 instead of silently rotting.
import { escapeRegExp } from "../../src/utils/escapeRegExp.ts";

// @ts-expect-error escapeRegExp takes a string, not a number (TS2345)
export const escapedNumber = escapeRegExp(42);
