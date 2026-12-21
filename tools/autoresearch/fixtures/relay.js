// Nested RPC workers share only their parent's narrowly scoped UI transport.
export default function relay(pi) {
  pi.on("session_start", (_, ctx) => {
    globalThis[Symbol.for("armetiq.local.relay")] = (title, placeholder) => ctx.ui.input(title, placeholder);
  });
}
