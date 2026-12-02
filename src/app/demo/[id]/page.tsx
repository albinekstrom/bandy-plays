import DemoPlay from "@/components/DemoPlay";

/* A play in the open demo; the play itself is read from the visitor's browser. */
export default async function DemoPlayPage({ params }: PageProps<"/demo/[id]">) {
  const { id } = await params;
  return <DemoPlay id={id} />;
}
