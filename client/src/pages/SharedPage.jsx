import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import api from "../api/axios";
import Editor from "../components/editor/Editor";

/**
 * Opens a directly shared page at /pages/:pageId
 * Workspace members are redirected to the full workspace UI with sidebar
 * Users with page-only access see an editor-only view
 */
const SharedPage = () => {
  // used to navigate to dashboard or full workspace UI
  const navigate = useNavigate();
  // get page id from URL: /pages/:pageId
  const { pageId } = useParams();
  // stores page info shown in the shared-page header
  const [pageInfo, setPageInfo] = useState(null);
  // stores error message if page load fails
  const [error, setError] = useState("");
  // true while checking access and loading page data
  const [isLoading, setIsLoading] = useState(true);

  /**
   * On load, fetch the page and decide whether to redirect or show editor-only view
   */
  useEffect(() => {
    // prevents state updates after user leaves this page or pageId changes
    let isCancelled = false;

    // loads page data and routes user to workspace UI or shared editor view
    const resolveSharedPageRoute = async () => {
      try {
        // clear old error before trying again
        setError("");

        // show loading UI while request is in progress
        setIsLoading(true);

        // fetch page and access info from backend
        const response = await api.get(`/pages/${pageId}`);

        // stop if user already navigated away before response returned
        if (isCancelled) {
          return;
        }

        // read page data and whether user belongs to the page's workspace
        const { page, hasWorkspaceAccess } = response.data;

        // get workspace id whether workspace is populated or not
        const workspaceId = page.workspace?._id || page.workspace;

        // workspace members should use full workspace UI with sidebar
        if (hasWorkspaceAccess && workspaceId) {
          navigate(`/workspaces/${workspaceId}?page=${pageId}`, {
            replace: true,
          });
          return;
        }

        // page-only share: keep user on editor-only shared page view
        setPageInfo(page);
        setIsLoading(false);
      } catch (loadError) {
        // stop if effect was cleaned up before error handling runs
        if (isCancelled) {
          return;
        }

        // show backend error or fallback message
        setError(loadError.response?.data?.message || "Failed to load page");
        setIsLoading(false);
      }
    };

    // run route resolution when component mounts or pageId changes
    resolveSharedPageRoute();

    // cleanup runs when pageId changes or component unmounts
    return () => {
      isCancelled = true;
    };
  }, [navigate, pageId]);

  // show loading text while access check is running
  if (isLoading) {
    return <div className="shared-page">Loading page...</div>;
  }

  // show error UI if page could not be loaded
  if (error) {
    return (
      <div className="shared-page">
        {/* button to go back to dashboard */}
        <button type="button" onClick={() => navigate("/dashboard")}>
          ← Back to Dashboard
        </button>
        {/* display load/access error */}
        <p className="error">{error}</p>
      </div>
    );
  }

  // editor-only view for users with direct page access only
  return (
    <div className="shared-page">
      <header className="shared-page-header">
        {/* button to go back to dashboard */}
        <button type="button" onClick={() => navigate("/dashboard")}>
          ← Back to Dashboard
        </button>

        <div className="shared-page-meta">
          {/* label showing this page was shared directly */}
          <p className="shared-page-label">Shared with you</p>
          {/* show workspace name and page owner */}
          <p>
            {pageInfo?.workspace?.name || "Workspace"} ·{" "}
            {pageInfo?.owner?.username || "Unknown owner"}
          </p>
        </div>
      </header>

      {/* full page editor without workspace sidebar */}
      <Editor
        pageId={pageId}
        onPageUpdated={() => {}}
        onPageArchive={() => navigate("/dashboard")}
        onPageDeleted={() => navigate("/dashboard")}
      />
    </div>
  );
};

export default SharedPage;
