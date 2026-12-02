import { notFound } from "next/navigation";

/* Nothing under /platform but /platform itself: every other path is a 404, signed in or not. */
export default function NotHere() {
  notFound();
}
