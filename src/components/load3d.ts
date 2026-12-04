/* The 3D view's code, loaded only when needed. One import site for the editor (next/dynamic) and
   for keeping it ready for offline viewing (OfflineKeep): the bundler gives each import() its own
   loader chunk, so loading it from anywhere else would leave the editor's chunk uncached. */
export const load3d = () => import("./View3D");
