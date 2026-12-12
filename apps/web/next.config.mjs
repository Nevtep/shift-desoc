// Legacy global list routes forward to their community-scoped page when the
// caller already says which community (SHI-213). Without ?communityId the
// global page stays as the cross-community view.
const legacyListRedirects = [
  ["/requests", "coordination/requests"],
  ["/drafts", "coordination/drafts"],
  ["/governance/proposals", "governance/proposals"]
].map(([source, scoped]) => ({
  source,
  has: [{ type: "query", key: "communityId", value: "(?<communityId>[1-9][0-9]*)" }],
  destination: `/communities/:communityId/${scoped}`,
  permanent: false
}));

const nextConfig = {
  reactStrictMode: true,
  typedRoutes: true,
  experimental: {
    serverActions: {}
  },
  async redirects() {
    return legacyListRedirects;
  }
};

export default nextConfig;
