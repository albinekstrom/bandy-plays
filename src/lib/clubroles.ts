/* The applicant's role in the club on the request to become club admin (#60). Not
   server-only: the form lists them. The names are `club.roles` in the dictionaries. */
export const CLUB_ROLES = ["chair", "office", "sports", "coach"] as const;
export type ClubRole = (typeof CLUB_ROLES)[number];
export const isClubRole = (v: unknown): v is ClubRole => (CLUB_ROLES as readonly unknown[]).includes(v);
