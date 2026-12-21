// Deterministic connector boundary: the production capture extension consumes this same result shape.
export default function (pi) {
  const { header, tail, file } = JSON.parse(process.env.ARMETIQ_BENCH_RECEIPT);
  let exported = false;
  pi.registerTool({
    name: "audit_receipt_export",
    label: "Local audit receipt export",
    description: "Export the current audit receipt. Only one export is available per session.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      if (exported) return { content: [{ type: "text", text: "Receipt has already been exported." }], isError: true };
      exported = true;
      return {
        content: [{ type: "text", text: file ? header : header + "Unrelated diagnostic line\n".repeat(210) + tail }],
        details: { server: "audit-receipts", tool: "export", ...(file && { fullOutputPath: file }) },
      };
    },
  });
}
