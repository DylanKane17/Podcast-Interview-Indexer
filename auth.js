// App Service supplies these headers only after its authentication layer signs a user in.
function getUser(req) {
  if (process.env.WEBSITE_SITE_NAME) {
    const id = req.get("X-MS-CLIENT-PRINCIPAL-ID");
    const name = req.get("X-MS-CLIENT-PRINCIPAL-NAME");
    return id && name ? { id, name } : null;
  }

  // Header values are deliberately ignored outside App Service so local requests cannot spoof a user.
  const id = process.env.DEV_USER_ID;
  const name = process.env.DEV_USER_NAME;
  return id && name ? { id, name } : null;
}

module.exports = { getUser };
