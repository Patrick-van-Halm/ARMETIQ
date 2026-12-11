import type { ExternalPackage } from "./code-graph-imports";

export const ecosystemNames = {
  Npm: "npm",
  Cargo: "Cargo",
  Go: "Go",
  Python: "Python",
} as const;

export function packageUrl({ ecosystem, name, version }: ExternalPackage) {
  const path = name.split("/").map(encodeURIComponent).join("/");
  const release = version ? encodeURIComponent(version) : "";
  switch (ecosystem) {
    case "Npm":
      return `https://www.npmjs.com/package/${path.replace(/^%40/, "@")}${release ? `/v/${release}` : ""}`;
    case "Cargo":
      return release
        ? `https://docs.rs/${path}/${release}`
        : `https://crates.io/crates/${path}`;
    case "Go":
      return `https://pkg.go.dev/${path}${release ? `@${release}` : ""}`;
    case "Python":
      return `https://pypi.org/project/${path}/${release ? `${release}/` : ""}`;
  }
}
