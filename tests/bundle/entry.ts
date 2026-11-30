import { pipe } from "../../src/index.ts";

console.log(await pipe("x")({ a: () => 1 }).run(0));
