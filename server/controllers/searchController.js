const Block = require("../models/Block");
const Page = require("../models/Page");
const PagePermission = require("../models/Permission");
const Workspace = require("../models/Workspace");

/**
 * Escape special regex characters
 * E.g.,: "." becomes "\." so searching "." looks for an actual period instead of matching every character
 */
const escapeRegex = (value) => {
  // replace regex special chars with escaped versions so search treats them as normal text
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
};

// Returns workspace IDs where the user is a member
const getAccessibleWorkspaceIds = async (userId) => {
  // find every workspace where this user is listed in members
  const accessibleWorkspaces = await Workspace.find({
    "members.user": userId,
  }).select("_id");

  // return only the workspace IDs
  return accessibleWorkspaces.map((workspace) => workspace._id);
};

// Returns page IDs shared directly with the user by email
const getDirectlySharedPageIds = async (userId) => {
  // find every page permission row for this user
  const directPermissions = await PagePermission.find({
    user: userId,
    role: {
      $in: ["OWNER", "EDITOR", "VIEWER"],
    },
  }).select("page");

  // return only the page IDs from those permissions
  return directPermissions.map((permission) => permission.page);
};

// Builds a MongoDB filter for non-archived pages the user can access
const buildAccessiblePagesFilter = (
  userId,
  accessibleWorkspaceIds,
  directlySharedPageIds,
) => ({
  // only search active pages
  isArchived: false,
  // page is accessible if any of these conditions is true
  $or: [
    // user owns the page
    { owner: userId },
    // page belongs to a workspace the user is in
    { workspace: { $in: accessibleWorkspaceIds } },
    // page was shared directly with the user
    { _id: { $in: directlySharedPageIds } },
  ],
});

// Adds hasWorkspaceAccess so the client knows whether to open the full workspace UI
const enrichPageResult = (page, accessibleWorkspaceIdSet) => {
  // convert mongoose document to plain object
  const pageObject = page.toObject();
  // get workspace id whether workspace is populated or not
  const workspaceId = pageObject.workspace?._id || pageObject.workspace;

  return {
    // keep all existing page fields
    ...pageObject,
    // true if user is a member of this page's workspace
    hasWorkspaceAccess: accessibleWorkspaceIdSet.has(workspaceId?.toString()),
  };
};

/**
 * Search pages and blocks the current user can access (all workspaces + direct shares)
 */
const search = async (req, res) => {
  try {
    // read search text from query string: GET /api/search?q=...
    const { q } = req.query;

    // if query is missing or blank
    if (!q?.trim()) {
      return res.status(400).json({
        message: "Search query is required",
      });
    }

    // remove leading and trailing spaces
    const trimmedQuery = q.trim();

    // escape regex characters so special symbols are searched literally
    const escapedQuery = escapeRegex(trimmedQuery);

    // get every workspace this user belongs to
    const accessibleWorkspaceIds = await getAccessibleWorkspaceIds(
      req.user._id,
    );

    // store workspace ids as strings for fast lookup
    const accessibleWorkspaceIdSet = new Set(
      accessibleWorkspaceIds.map((workspaceId) => workspaceId.toString()),
    );

    // get every page shared directly with this user
    const directlySharedPageIds = await getDirectlySharedPageIds(req.user._id);

    // build base filter for pages this user can access
    const accessiblePagesFilter = buildAccessiblePagesFilter(
      req.user._id,
      accessibleWorkspaceIds,
      directlySharedPageIds,
    );

    // find accessible pages whose title matches the query
    const pages = await Page.find({
      ...accessiblePagesFilter,
      title: {
        $regex: escapedQuery,
        $options: "i", // case-insensitive match
      },
    })
      .populate("workspace", "name") // include workspace name in results
      .sort({ updatedAt: -1 }); // newest pages first

    // find all accessible page ids for block search
    const accessiblePages = await Page.find(accessiblePagesFilter).select(
      "_id",
    );
    const accessiblePageIds = accessiblePages.map((page) => page._id);

    // find blocks with matching text only inside accessible pages
    const blocks = await Block.find({
      page: { $in: accessiblePageIds },
      "content.text": {
        $regex: escapedQuery,
        $options: "i", // case-insensitive match
      },
    })
      .populate({
        path: "page",
        select: "title icon workspace",
        populate: { path: "workspace", select: "name" }, // include page + workspace info
      })
      .sort({ updatedAt: -1 }); // newest blocks first

    return res.status(200).json({
      query: trimmedQuery,
      // add hasWorkspaceAccess to each page result
      pages: pages.map((page) =>
        enrichPageResult(page, accessibleWorkspaceIdSet),
      ),
      // add hasWorkspaceAccess to each block's page info
      blocks: blocks.map((block) => {
        const blockObject = block.toObject();

        if (blockObject.page) {
          // get workspace id from populated or unpopulated page field
          const workspaceId =
            blockObject.page.workspace?._id || blockObject.page.workspace;

          blockObject.page = {
            ...blockObject.page,
            // true if user can open full workspace UI for this block's page
            hasWorkspaceAccess: accessibleWorkspaceIdSet.has(
              workspaceId?.toString(),
            ),
          };
        }

        return blockObject;
      }),
    });
  } catch (error) {
    // return 500 if database query or processing fails
    return res.status(500).json({
      message: "Search failed",
      error: error.message,
    });
  }
};

module.exports = {
  search,
};
