// For tests only: stands in for client-side modules (next/link, the client i18n context)
// that can't load under the react-server condition. Pages are called, never rendered, so
// nothing here runs.
export default function ClientStub() { return null; }
