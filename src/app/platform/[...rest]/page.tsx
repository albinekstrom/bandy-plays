import { notFound } from "next/navigation";

/* Every path under /platform that isn't one of its pages (lag/[id], klubbar, konton, logg, logg/csv)
   is a 404, signed in or not. Those pages answer 404 too unless the operator is signed in. */
export default function NotHere() {
  notFound();
}
