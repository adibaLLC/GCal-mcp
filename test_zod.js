import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

const schema = z.object({
  name: z.string().describe("Name")
});

console.log(JSON.stringify(zodToJsonSchema(schema), null, 2));
