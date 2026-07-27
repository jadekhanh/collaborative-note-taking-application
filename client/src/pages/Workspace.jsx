/**
 * Flow:
 * Dashboard
 * User clicks Workspace
 * Url changes
 * Workspace.jsx loads
 * Load workspace info
 * Load pages
 * Show sidebar
 * Show editor
 */

import { useEffect, useState } from "react";
// useNavigate = automatically moves to a new link after login succeeds instead of user clicking the new link to move forward
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import api from "../api/axios";
import Editor from "../components/editor/Editor";
import SearchModal from "../components/modals/SearchModal";
import ArchivedPagesPanel from "../components/panels/ArchivedPagesPanel";
import Sidebar from "../components/sidebar/Sidebar";
import { useAuth } from "../context/AuthContext";
import { recordRecentPage } from "../utils/pageSidebarStorage";

/**
 * React component = a function that returns UI
 * This is Workspace page
 */
const Workspace = () => {
  const navigate = useNavigate();
  // Current user
  const { user } = useAuth();

  // Extract workspaceId from the URL
  const { workspaceId } = useParams();

  // read query string from URL, e.g. /workspaces/abc?page=123&block=456
  const [searchParams] = useSearchParams();

  // page id to open when navigating from search or shared page redirect
  const pageFromQuery = searchParams.get("page");

  // block id to scroll to and highlight after the page opens
  const blockFromQuery = searchParams.get("block");

  // Current workspace information
  const [workspace, setWorkspace] = useState(null);

  // All non-archived pages inside the workspace
  const [pages, setPages] = useState([]);

  // ID of the page currently opened in Editor
  const [selectedPageId, setSelectedPageId] = useState(null);

  // Block to scroll to after opening a page from search
  const [highlightBlockId, setHighlightBlockId] = useState(null);

  // Error displayed when a request fails
  const [error, setError] = useState("");

  // Controls whether the search modal is open
  const [isSearchOpen, setIsSearchOpen] = useState(false);

  // Controls whether the archived-pages panel is open
  const [isArchivedPagesOpen, setIsArchivedPagesOpen] = useState(false);

  // Get the current authenticated user's ID
  const currentUserId = user?._id || user?.id;
  // Find the current user's membership inside this workspace
  const currentMember = workspace?.members?.find((member) => {
    const memberUserId = member.user?._id || member.user;
    return memberUserId?.toString() === currentUserId?.toString();
  });
  // Boolean whether this user has editor access (is workspace OWNER or EDITOR)
  const canEditWorkspace =
    currentMember?.role === "OWNER" || currentMember?.role === "EDITOR";

  // useEffect() = run the following code whenever the component loads or when specified dependencies change
  useEffect(() => {
    // load the workspace and its pages whenever workspaceId changes
    const loadWorkspace = async () => {
      try {
        // get workspace from calling GET /api/workspaces/:workspaceId
        const workspaceResponse = await api.get(`/workspaces/${workspaceId}`);
        // set workspace from res
        setWorkspace(workspaceResponse.data.workspace);

        // get pages from calling GET/api/pages/workspaces/:workspaceId/
        const pagesResponse = await api.get(`/pages/workspaces/${workspaceId}`);

        // set pages from res
        const loadedPages = pagesResponse.data.pages;
        setPages(loadedPages);

        const matchingPage = loadedPages.find(
          (page) => page._id.toString() === pageFromQuery?.toString(),
        );

        // open requested page from query string, otherwise default to first page
        if (matchingPage) {
          setSelectedPageId(matchingPage._id);
        } else if (loadedPages.length > 0) {
          setSelectedPageId(loadedPages[0]._id);
        } else {
          setSelectedPageId(null);
        }

        if (blockFromQuery) {
          setHighlightBlockId(blockFromQuery);
        } else {
          setHighlightBlockId(null);
        }
      } catch (error) {
        setError(error.response?.data?.message || "Failed to load workspace");
      }
    };

    loadWorkspace();
  }, [workspaceId, pageFromQuery, blockFromQuery]);

  /**
   * Record the recently visited page
   * useEffect() because we want to run the code whenever the component loads or when specified dependencies change
   */
  useEffect(() => {
    // if the current user is not logged in, the workspace is not loaded, or the selected page is not set, do nothing
    if (!currentUserId || !workspaceId || !selectedPageId) {
      return;
    }

    // record current page as the recently visited page by calling recordRecentPage()
    recordRecentPage(currentUserId, workspaceId, selectedPageId);
  }, [currentUserId, workspaceId, selectedPageId]);

  /**
   * Handle create a page
   * Create either:
   * - a top-level page when parentPage = null
   * - a nested child page when parentPage is a pageId
   */
  const handleCreatePage = async (parentPage = null) => {
    // if this user is workspace viewer only, do nothing
    if (!canEditWorkspace) {
      return;
    }

    try {
      // reset error message
      setError("");

      // create page by calling POST /api/pages/
      const res = await api.post("/pages", {
        title: "Untitled",
        workspaceId,
        parentPage,
      });

      // set list of pages where the newly created page appear last
      setPages((prevPages) => [...prevPages, res.data.page]);
      // open the newly created page
      setSelectedPageId(res.data.page._id);
    } catch (error) {
      setError(error.response?.data?.message || "Failed to create page");
    }
  };

  /**
   * Handle restore page
   */
  const handlePageRestored = (restoredPage) => {
    // set lits of pages inside the workspace
    setPages((prevPages) => {
      // prevent accidentally adding the same page twice
      const alreadyExists = prevPages.some(
        (page) => page._id === restoredPage._id,
      );

      if (alreadyExists) {
        return prevPages;
      }

      return [...prevPages, restoredPage];
    });

    // open the restored page
    setSelectedPageId(restoredPage._id);
  };

  /**
   * Handle archive page
   */
  const handlePageArchived = (pageId) => {
    setPages((prevPages) => {
      // create new pages list
      const remainingPages = [];

      // only push non-archived pages
      for (const page of prevPages) {
        if (page._id !== pageId) {
          remainingPages.push(page);
        }
      }

      // if the archived page is the page that is displayed on editor
      if (selectedPageId === pageId) {
        // display the 1st page in the remaining pages list
        setSelectedPageId(remainingPages[0]?._id || null);
      }

      return remainingPages;
    });
  };

  /**
   * Toggle whether the current user favorited a page
   */
  const handleToggleFavorite = async (pageId) => {
    try {
      // reset error message
      setError("");

      // update page favorite status by calling PATCH /api/pages/:pageId/favorite
      const res = await api.patch(`/pages/${pageId}/favorite`);
      // update the page list in the sidebar
      handleUpdatePage(res.data.page);
    } catch (error) {
      setError(
        error.response?.data?.message || "Failed to update page favorite",
      );
    }
  };

  /**
   * Handle update a page
   * When a page is updated, the sidebar is updated to push the newly updated page on top
   */
  const handleUpdatePage = (updatedPage) => {
    setPages((prevPages) => {
      // create new pages list
      const newPages = [];

      for (const page of prevPages) {
        // replace the old page with the new updated page
        if (page._id === updatedPage._id) {
          newPages.push(updatedPage);
        }
        // push the rest
        else {
          newPages.push(page);
        }
      }

      return newPages;
    });
  };

  /**
   * Handle delete a page
   * When a page is deleted, the sidebar is updated to remove the deleted page from the list
   */
  const handleDeletePage = (deletedPageId) => {
    setPages((prevPages) => {
      // create new pages list
      const newPages = [];

      // only push the pages that is not deleted
      for (const page of prevPages) {
        if (page._id !== deletedPageId) {
          newPages.push(page);
        }
      }

      // if the page deleted is the page being displayed in editor, display the 1st page in the remaining pages list
      if (selectedPageId === deletedPageId) {
        setSelectedPageId(newPages[0]?._id || null);
      }

      return newPages;
    });
  };

  // return page UI
  return (
    <div className="workspace-page">
      {/* SearchModal remains owned by Workspace because selecting a search result changes selectedPageId in Workspace state */}
      <SearchModal
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        onSelectResult={({
          pageId,
          workspaceId: pageWorkspaceId,
          hasWorkspaceAccess,
          blockId = null,
        }) => {
          const targetWorkspaceId = pageWorkspaceId?._id || pageWorkspaceId;

          if (targetWorkspaceId?.toString() === workspaceId) {
            setSelectedPageId(pageId);
            setHighlightBlockId(blockId);
            return;
          }

          if (hasWorkspaceAccess && targetWorkspaceId) {
            const params = new URLSearchParams({ page: pageId });

            if (blockId) {
              params.set("block", blockId);
            }

            navigate(`/workspaces/${targetWorkspaceId}?${params.toString()}`);
            return;
          }

          navigate(`/pages/${pageId}`);
        }}
      />

      {/* Open the archived-pages panel, only visible to workspace OWNER and EDITOR */}
      {canEditWorkspace && (
        <button
          type="button"
          className="floating-archive-button"
          onClick={() => setIsArchivedPagesOpen(true)}
        >
          Archived
        </button>
      )}

      {/* Display archived pages and allow restoring them */}
      <ArchivedPagesPanel
        workspaceId={workspaceId}
        isOpen={isArchivedPagesOpen}
        canEdit={canEditWorkspace} // only visible to workspace OWNER and EDITOR
        onClose={() => setIsArchivedPagesOpen(false)}
        onPageRestored={handlePageRestored}
      />

      {/*
       * Sidebar displays workspace information and the nested page tree.
       * The Search button lives inside Sidebar
       */}
      <Sidebar
        workspace={workspace}
        pages={pages}
        selectedPageId={selectedPageId}
        currentUserId={currentUserId}
        canEdit={canEditWorkspace}
        onSelectPage={setSelectedPageId}
        onCreatePage={handleCreatePage}
        onOpenSearch={() => setIsSearchOpen(true)}
        onToggleFavorite={handleToggleFavorite}
      />

      <main className="workspace-main">
        {/* Display an API error when one exists. */}
        {error && <p className="error">{error}</p>}

        {selectedPageId ? (
          /*
           * Editor owns page editing behavior, but Workspace owns
           * the page list shown in Sidebar. When a page is edited via Editor, call these callbacks so Workspace are notified
           */
          <Editor
            pageId={selectedPageId}
            highlightBlockId={highlightBlockId}
            onHighlightBlockHandled={() => setHighlightBlockId(null)}
            onPageUpdated={handleUpdatePage}
            onPageDeleted={handleDeletePage}
            onPageArchive={handlePageArchived}
          />
        ) : (
          /*
           * Display an empty state when the workspace has no pages or when no page is selected
           */
          <div className="empty-editor">
            <h2>No page selected</h2>

            {canEditWorkspace && (
              <button type="button" onClick={() => handleCreatePage(null)}>
                Create a page
              </button>
            )}
          </div>
        )}
      </main>
    </div>
  );
};

export default Workspace;
