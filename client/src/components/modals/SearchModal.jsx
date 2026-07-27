import { useEffect, useState } from "react";
import api from "../../api/axios";

// Returns the workspace label
// If the page has a workspace, return the workspace name
// Otherwise, return "Workspace"
const getWorkspaceLabel = (page) => {
  return page?.workspace?.name || "Workspace";
};

/**
 * Create Search Modal component to search for pages and blocks
 * @params:
 * - isOpen = boolean to indicate if the Search Model is opened by user
 * - onClose = function to close the modal
 * - onSelectResult = function called when user clicks a search result
 */
const SearchModal = ({ isOpen, onClose, onSelectResult }) => {
  // text the user types into the search box
  const [query, setQuery] = useState("");
  // page title matches returned from search API
  const [pages, setPages] = useState([]);
  // block text matches returned from search API
  const [blocks, setBlocks] = useState([]);
  // error message if search request fails
  const [error, setError] = useState("");

  /**
   * Debounced search: wait until user stops typing, then call search API
   */
  useEffect(() => {
    // do not search when input is empty
    if (!query.trim()) {
      return;
    }

    // prevents state updates after query changes or modal closes
    let isCancelled = false;

    // calls backend search endpoint
    const runSearch = async () => {
      try {
        // clear old error before new search
        setError("");

        // build query string: GET /api/search?q=...
        const searchParams = new URLSearchParams({
          q: query.trim(),
        });

        // get matching pages and blocks from backend
        const res = await api.get(`/search?${searchParams.toString()}`);

        // ignore result if user already typed a newer query
        if (isCancelled) {
          return;
        }

        // save matching pages and blocks to React state
        setPages(res.data.pages || []);
        setBlocks(res.data.blocks || []);
      } catch (searchError) {
        // ignore error if effect was cleaned up
        if (isCancelled) {
          return;
        }

        setError(searchError.response?.data?.message || "Failed to search");
      }
    };

    // wait 420ms after last keystroke before searching
    const timeoutId = setTimeout(runSearch, 420);

    // cleanup when query changes or component unmounts
    return () => {
      isCancelled = true;
      clearTimeout(timeoutId);
    };
  }, [query]);

  // reset search state and close the modal
  const closeSearchModal = () => {
    setQuery("");
    setPages([]);
    setBlocks([]);
    setError("");
    onClose();
  };

  // send selected page/block info to Workspace and close modal
  const handleSelectPage = (page, blockId = null) => {
    onSelectResult({
      pageId: page._id,
      workspaceId: page.workspace?._id || page.workspace,
      hasWorkspaceAccess: page.hasWorkspaceAccess,
      blockId,
    });
    closeSearchModal();
  };

  // render nothing when modal is closed
  if (!isOpen) {
    return null;
  }

  return (
    <div className="modal-backdrop">
      <div className="modal">
        <div className="modal-header">
          <h2>Search</h2>

          <button type="button" onClick={closeSearchModal}>
            ×
          </button>
        </div>

        {error && <p className="error">{error}</p>}

        <input
          className="modal-input"
          value={query}
          onChange={(event) => {
            const newQuery = event.target.value;
            setQuery(newQuery);

            if (!newQuery.trim()) {
              setPages([]);
              setBlocks([]);
              setError("");
            }
          }}
          placeholder="Search pages and blocks you have access to"
          autoFocus
        />

        <h3>Pages</h3>
        {pages.map((page) => {
          return (
            <button
              key={page._id}
              type="button"
              className="search-result"
              onClick={() => handleSelectPage(page)}
            >
              <strong>{page.title}</strong>
              <span>{getWorkspaceLabel(page)}</span>
            </button>
          );
        })}

        <h3>Blocks</h3>
        {blocks.map((block) => {
          return (
            <button
              type="button"
              key={block._id}
              className="search-result"
              onClick={() => handleSelectPage(block.page, block._id)}
            >
              <strong>{block.page?.title}</strong>
              <span>
                {getWorkspaceLabel(block.page)} · {block.content?.text}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default SearchModal;
