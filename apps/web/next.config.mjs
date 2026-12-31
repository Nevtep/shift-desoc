// Legacy global list routes forward to their community-scoped page when the
// caller already says which community (SHI-213). Without ?communityId the
// global page stays as the cross-community view.
const legacyListRedirects = [
  ["/requests", "coordination/requests"],
  ["/drafts", "coordination/drafts"],
  ["/governance/proposals", "governance/proposals"],
  ["/marketplace", "commerce/marketplace"],
  ["/housing", "commerce/housing"]
].map(([source, scoped]) => ({
  source,
  has: [{ type: "query", key: "communityId", value: "(?<communityId>[1-9][0-9]*)" }],
  destination: `/communities/:communityId/${scoped}`,
  permanent: false
}));

// The global offer/reservation placeholder routes were retired (SHI-235): the
// working flows are community-scoped, so these land on the community picker.
const retiredGlobalCommerceRedirects = ["marketplace", "housing"].map((root) => ({
  source: `/${root}/:path+`,
  destination: `/${root}`,
  permanent: false
}));

const nextConfig = {
  reactStrictMode: true,
  typedRoutes: true,
  experimental: {
    serverActions: {}
  },
  async redirects() {
    return [...legacyListRedirects, ...retiredGlobalCommerceRedirects];
  }
};

export default nextConfig;
