const PagePermission = require("../models/Permission");
const Workspace = require("../models/Workspace");

// higher number = stronger permission when comparing roles
const ROLE_PRIORITY = {
  VIEWER: 1,
  EDITOR: 2,
  OWNER: 3,
};

// Returns the user's role inside a workspace, or null if they are not a member
const getWorkspaceRole = async (workspaceId, userId) => {
  // get workspace
  const workspace = await Workspace.findById(workspaceId);
  if (!workspace) {
    return null;
  }

  // find this user inside the workspace members list
  const member = workspace.members.find(
    (workspaceMember) => workspaceMember.user.toString() === userId.toString(),
  );

  // return member role, or null if user is not in this workspace
  return member?.role || null;
};

// Returns the user's effective role on a page (owner, direct share, or workspace role)
const getPageRole = async (page, userId) => {
  // page owner always has OWNER access on this page
  if (page.owner.toString() === userId.toString()) {
    return "OWNER";
  }

  // check if this page was shared directly with the user
  const pagePermission = await PagePermission.findOne({
    page: page._id,
    user: userId,
  });

  // check if user belongs to the page's workspace
  const workspaceRole = await getWorkspaceRole(page.workspace, userId);

  // start with direct page share role if one exists
  let finalPageRole = null;

  // use page-specific permission first when present
  if (pagePermission?.role) {
    finalPageRole = pagePermission.role;
  }

  // combine workspace role with page role and keep the stronger one
  if (workspaceRole) {
    // if no direct page role yet, use workspace role
    if (!finalPageRole) {
      // workspace owners get editor access on pages, not page owner
      if (workspaceRole === "OWNER") {
        finalPageRole = "EDITOR";
      } else {
        finalPageRole = workspaceRole;
      }
    } else if (ROLE_PRIORITY[workspaceRole] > ROLE_PRIORITY[finalPageRole]) {
      // workspace role is stronger than direct page role, so upgrade it
      if (workspaceRole === "OWNER") {
        finalPageRole = "EDITOR";
      } else {
        finalPageRole = workspaceRole;
      }
    }
  }

  // return final role, or null if user has no access
  return finalPageRole;
};

// Returns true if user can edit page content
const canEditPage = (pageAccessRole) =>
  pageAccessRole === "OWNER" || pageAccessRole === "EDITOR";

// Returns true if user can view the page at all
const canViewPage = (pageAccessRole) => Boolean(pageAccessRole);

module.exports = {
  getPageRole,
  canEditPage,
  canViewPage,
};
