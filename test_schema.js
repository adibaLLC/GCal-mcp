const schema = {
  type: "object",
  properties: {
    name: { type: "string" },
    nested: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "number" }
      }
    }
  },
  additionalProperties: false
};

const removeAdditionalProperties = (obj) => {
  if (Array.isArray(obj)) {
    obj.forEach(removeAdditionalProperties);
  } else if (obj !== null && typeof obj === 'object') {
    delete obj.additionalProperties;
    for (const key in obj) removeAdditionalProperties(obj[key]);
  }
};

removeAdditionalProperties(schema);
console.log(JSON.stringify(schema, null, 2));
