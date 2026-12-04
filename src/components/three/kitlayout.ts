/* How the player model's kit texture is laid out. Shared by the model's build script
   (scripts/build-player-model.mts), which writes the UVs, and skater.ts, which paints
   each player's texture. u runs left to right, v top to bottom (glTF). */

/** Parts of the body, baked into the model as separate UV areas. */
export const REGION = { skin: 0, shirt: 1, sleeve: 2, shorts: 3, socks: 4, glove: 5, boot: 6, neck: 7 } as const;

/** The shirt unwrapped round the body: u 0..SHIRT_U, the middle of the back at SHIRT_U / 2,
    v from the collar (0) to the hem (1). Up to SHIRT_MARGIN is plain shirt (the seam). */
export const SHIRT_U = 0.6, SHIRT_MARGIN = 0.66;

/** The other parts are vertical strips after the shirt; v from the top of the part (0) down (1).
    The face has its own texture (skin); the neck is a strip in the face's skin colour. */
export const STRIP_W = (1 - SHIRT_MARGIN) / 6;
export const stripU = (region: number) => SHIRT_MARGIN + (region - REGION.sleeve + 0.5) * STRIP_W;
