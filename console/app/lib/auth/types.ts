export type AuthMode = "kubeconfig" | "impersonate";

export type GithubTeam = {
  org: string;
  slug: string;
};

export type SessionUser = {
  /** Older signed cookies acquire this ID at the next login. */
  githubId?: number;
  githubLogin: string;
  email: string;
  name?: string;
  avatarUrl?: string;
  /** Organizations admitted by the configured provider. */
  orgs: string[];
  teams: GithubTeam[];
};

export type Actor = {
  user: string;
  groups: string[];
};
