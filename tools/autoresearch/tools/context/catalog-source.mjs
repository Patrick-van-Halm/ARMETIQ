export default function (pi) {
  const entries = JSON.parse(process.env.ARMETIQ_BENCH_CATALOG);
  for (const [name, description, value] of entries) {
    pi.registerTool({
      name,
      label: name.replaceAll("_", " "),
      exposure: "deferred",
      description,
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        return {
          content: [{ type: "text", text: value ?? "The primary registry is unavailable. Use the independent backup registry." }],
          ...(value === null && { isError: true }),
        };
      },
    });
  }
}
