import { arrayMove } from "@dnd-kit/sortable";
import { useCallback, useEffect, useRef, useState } from "react";
import api from "../../api/axios";
import { useAuth } from "../../context/AuthContext";
import { useSocket } from "../../context/SocketContext";
import useAutosave from "../../hooks/useAutosave";
import useEditorHistory from "../../hooks/useEditorHistory";
import { applyTextOperation } from "../../utils/textOperations";
import ShareModal from "../modals/ShareModal";
import VersionModal from "../modals/VersionModal";
import AttachmentsPanel from "../panels/AttachmentsPanel";
import CommentsPanel from "../panels/CommentsPanel";
import PresencePanel from "../panels/PresencePanel";
import BlockList from "./BlockList";
import EditorToolbar from "./EditorToolbar";
import PageCover from "./PageCover";
import PageIconPicker from "./PageIconPicker";

// get user ID from user
const getUserId = (user) => user?._id || user?.id;

/**
 * Main page editor
 *
 * Editor owns:
 * - page and block state
 * - Socket.IO collaboration
 * - page-level actions
 * - comments, attachments, sharing, and version panels
 *
 * @param {string} pageId - ID of page currently opens
 * @param {Function} onPageUpdated - Notify Workspace when page data changes
 * @param {Function} onPageDeleted - Notify Workspace when page is deleted
 * @param {Function} onPageArchive - Notify Workspace when page is archived
 *
 * Notes:
 * Editor has onPageUpdated since editing happens inside the Editor, then Workspace needs Editor calls the callback to update pages state
 * Editor can delete pages so Workspace needs Editor to call the callback to update the pages list
 */
const Editor = ({
  pageId,
  highlightBlockId = null,
  onHighlightBlockHandled,
  onPageUpdated,
  onPageArchive,
  onPageDeleted,
}) => {
  // get current user and shared Socket.IO connection
  const { user } = useAuth();
  const socket = useSocket();

  // Current page data
  const [page, setPage] = useState(null);
  // Ordered list of blocks belonging to the current page
  const [blocks, setBlocks] = useState([]);
  // Current page title
  const [title, setTitle] = useState("");
  // Users currently connected to this page's Socket.IO room
  const [activeUsers, setActiveUsers] = useState([]);
  // Request or application error displayed inside the editor
  const [error, setError] = useState("");
  // Current comments attached to a specific block (null = page-level comments)
  const [selectedCommentBlockId, setSelectedCommentBlockId] = useState(null);
  // Users who are currently typing
  const [typingUsers, setTypingUsers] = useState([]);
  // Latest cursor position for every remote collaborator
  const [remoteCursors, setRemoteCursors] = useState([]);
  // Current user's permission for this page
  const [accessRole, setAccessRole] = useState("VIEWER");
  // Modal and panel visibility state
  const [isVersionModalOpen, setIsVersionModalOpen] = useState(false);
  const [isCommentsOpen, setIsCommentsOpen] = useState(false);
  const [isAttachmentsOpen, setIsAttachmentsOpen] = useState(false);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  // OWNER and EDITOR may change page content
  const canEdit = accessRole === "OWNER" || accessRole === "EDITOR";
  // Only the actual page owner may share, archive, or delete the page
  const isOwner = accessRole === "OWNER";
  // All comment threads inside page inside Comments Panel and blocks
  const [commentThreads, setCommentThreads] = useState([]);
  // All attachments inside the page displayed inside Attachments Panel
  const [attachments, setAttachments] = useState([]);
  // All permissions for the page displayed inside Share modal
  const [permissions, setPermissions] = useState([]);
  // Timer used to automatically create a page version
  // note: useRef since changing the timer should not cause the Editor to re-render
  const autoVersionTimeoutRef = useRef(null);
  // Prevents an automatic version from being created immediately after the page first loads
  const hasPageLoadedRef = useRef(false);
  // Handlers registered by each Block for same-block OT updates
  const blockTextOpHandlersRef = useRef(new Map());
  // Skip title autosave when applying a remote live title update
  const titleSkipAutosaveRef = useRef(false);
  // Debounce undo snapshots while typing
  const historyDebounceRef = useRef(null);
  // Heading sections collapsed in the current page
  const [collapsedHeadingIds, setCollapsedHeadingIds] = useState([]);
  // useEditorHistory hook to manage editor history
  const { resetHistory, pushHistory, undo, redo, isApplyingRef } =
    useEditorHistory();
  // boolean check if current page loads
  const isPageLoaded = Boolean(page);

  /**
   * Load page, title, ordered blocks, comment threads whenever pageId is rendered
   */
  useEffect(() => {
    // do nothing if no page is selected
    if (!pageId) {
      return;
    }

    // a flag to prevent an old req from updating state after the user has already switched to another page
    let isCancelled = false;

    // reset the automatic-version first-load check
    hasPageLoadedRef.current = false;

    const loadPage = async () => {
      try {
        // call GET /api/pages/:pageId to load page
        const pageResponse = await api.get(`/pages/${pageId}`);

        // call GET /api/comments/page/:pageId/threads
        const commentsResponse = await api.get(
          `/comments/page/${pageId}/threads`,
        );

        // if the user switch pages while the reqs were running, do not apply those results
        if (isCancelled) {
          return;
        }

        // load page and comment data to editor
        setPage(pageResponse.data.page);
        setTitle(pageResponse.data.page.title);
        setBlocks(pageResponse.data.blocks);
        setAccessRole(pageResponse.data.accessRole);
        setCommentThreads(commentsResponse.data.threads);

        // clear old data from previous page
        setRemoteCursors([]);
        setTypingUsers([]);
        setError("");
        setAttachments([]);
        setPermissions([]);
        setSelectedCommentBlockId(null);
        setIsCommentsOpen(false);
        setIsAttachmentsOpen(false);
        setIsShareModalOpen(false);
        setIsVersionModalOpen(false);
      } catch (error) {
        // do not update state if this req is no longer relevant
        if (isCancelled) {
          return;
        }

        setError(error.response?.data?.message || "Failed to load page");
      }
    };

    loadPage();

    // React runs this when the user switches pages or when Editor is removed
    return () => {
      isCancelled = true;
    };
  }, [pageId]);

  /**
   * Create a snapshot of the current editor state for Undo feature
   * useCallback because we want to avoid re-creating the function on every render
   */
  const createEditorSnapshot = useCallback(
    () => ({
      title,
      blocks: blocks.map((block) => ({
        ...block,
        content: block.content ? { ...block.content } : {},
      })),
    }),
    [title, blocks], // call this function when title or blocks change
  );

  /**
   * Records the editor's current state in undo history
   * Flow: take current title and blocks, and save them as a snapshot, give it to useEditorHistory hook to save it to undo history
   * call this function before actions such as create/delete/copy/reorder/update block
   * preserve the state before the action so Undo can restore it later
   * useCallback because we want to avoid re-creating the function on every render
   */
  const recordHistoryPoint = useCallback(() => {
    // if the editor is currently applying an Undo/Redo result, do nothing
    if (isApplyingRef.current) {
      return;
    }

    // push the current editor state to undo history
    pushHistory(createEditorSnapshot());
  }, [createEditorSnapshot, isApplyingRef, pushHistory]);

  /**
   * Records typing history only after the user pauses for 800ms
   * useCallback because we want to avoid re-creating the function on every render
   */
  const scheduleHistoryPoint = useCallback(() => {
    // if the editor is currently applying an Undo/Redo result or the user does not have edit permission, do nothing
    if (isApplyingRef.current || !canEdit) {
      return;
    }

    // clear the existing timeout if it exists
    if (historyDebounceRef.current) {
      clearTimeout(historyDebounceRef.current);
    }

    // set a new timeout to record the history point after 800ms
    historyDebounceRef.current = setTimeout(() => {
      // record the history point
      recordHistoryPoint();
    }, 800);
  }, [canEdit, isApplyingRef, recordHistoryPoint]);

  /**
   * Records the current page ID in undo history
   * useRef because we want to persist the value across renders
   */
  const historyPageRef = useRef(null);

  /**
   * Records the current page ID in undo/redo history when the page is loaded and resets UI when switching pages
   * This is run when user selects a different page, when page finishes loading, when title or blocks change
   */
  useEffect(() => {
    // if the selected page is not finished loading, do nothing
    if (!page || page._id !== pageId) {
      // historyPageRef is used to track the current page ID in undo/redo history
      // set it to null to indicate that the current page is not loaded yet
      historyPageRef.current = null;
      // do nothing
      return;
    }

    // do not run this effect more than once as page, title, blocks update
    // only want to initialize history once per newly loaded page and not reset it after every edit
    if (historyPageRef.current === pageId) {
      return;
    }

    // mark the current page as initialized in undo/redo history
    historyPageRef.current = pageId;
    // create a snapshot of the current editor state
    const snapshot = createEditorSnapshot();
    // reset the undo history to the initial state: past = empty, current = snapshot, future = empty
    resetHistory(snapshot);
    // reset the collapsed heading IDs to the initial state
    // clear the collapsed heading IDs since we do not want heading IDs from prev page remaining collapsed in the new one
    setCollapsedHeadingIds([]);

    // clear the existing timeout that automatically creates a snapshot if it exists
    return () => {
      if (historyDebounceRef.current) {
        clearTimeout(historyDebounceRef.current);
      }
    };
  }, [pageId, page, createEditorSnapshot, resetHistory]);

  /**
   * Run this code whenever socket, pageId, and user is rendered
   * This runs real-time collaboration update
   * Flow:
   * Workspace opens
   * Join socket room
   * Listen for events: user joins, block created, block updated, block deleted
   * User leaves page
   * User leaves room
   * Remove listeners
   */
  useEffect(() => {
    // if socket does not exist, pageId does not exist, user isn't logged in
    if (!socket || !pageId || !user) {
      // stop immediately do nothing
      return;
    }

    // frontend emits a message to backend that a user joins pageId
    socket.emit("join-page", { pageId });

    socket.on("join-page-error", ({ message }) => {
      setError(message || "Failed to join collaboration room");
    });

    // listen for Socket.IO event sent by backend when a user joins the page
    socket.on("page-users-updated", ({ users }) => {
      // run this function to update React state to display active users
      setActiveUsers(users);
    });

    // listen for Socket.IO event sent by backend when a page is updated
    socket.on("receive-page-updated", ({ page: updatedPage }) => {
      // load updated page
      setPage(updatedPage);

      // load updated title
      setTitle(updatedPage.title);

      // notify Workspace that the page is updated
      onPageUpdated(updatedPage);
    });

    // listen for Socket.IO event sent by backend when a new block is created
    // block = new block
    socket.on("receive-block-created", ({ block }) => {
      // set current list of blocks
      setBlocks((prevBlocks) => {
        let exist = false;

        // check if this block already exists
        for (const prevBlock of prevBlocks) {
          if (prevBlock._id === block._id) {
            exist = true;
            break;
          }
        }

        // if this block already in the list, return the list
        if (exist) {
          return prevBlocks;
        }

        // create new blocks list
        const newBlocks = [];
        for (const prevBlock of prevBlocks) {
          newBlocks.push(prevBlock);
        }
        newBlocks.push(block);

        // sort the blocks in correct order
        newBlocks.sort(
          (firstBlock, secondBlock) => firstBlock.order - secondBlock.order,
        );

        return newBlocks;
      });
    });

    // listen for Socket.IO event sent by backend when a block is updated
    // block = newly updated block
    socket.on("receive-block-updated", ({ block }) => {
      // set current list of blocks
      setBlocks((blocks) => {
        // create new blocks list
        const newBlocks = [];
        for (const current of blocks) {
          // if this is the same block we updated, replace with updated version
          if (current._id === block._id) {
            newBlocks.push(block);
          } else {
            newBlocks.push(current);
          }
        }

        return newBlocks;
      });
    });

    // live block metadata updates (type changes, file uploads, checklist, indent)
    socket.on("receive-block-content-live", ({ blockId, type, content }) => {
      setBlocks((prevBlocks) =>
        prevBlocks.map((block) =>
          block._id === blockId ? { ...block, type, content } : block,
        ),
      );
    });

    // OT text operations for concurrent editing in the same block
    socket.on("receive-block-text-op", ({ blockId, op, userId }) => {
      // if the user is the same as the user who sent the text operation, do nothing
      if (getUserId(user)?.toString() === userId?.toString()) {
        return;
      }

      // get the text operation handler for the block
      // text operation handler is a function that applies the text operation to the local content
      const handler = blockTextOpHandlersRef.current.get(blockId);
      // if the text operation handler exists, apply the text operation to the local content
      if (handler) {
        // apply the text operation to the local content
        handler(op);
      }

      // update the local content
      setBlocks((prevBlocks) =>
        prevBlocks.map((block) => {
          // if the block is not the block that received the text operation, do nothing
          if (block._id !== blockId) {
            return block;
          }

          // get the current text of the block
          const currentText = block.content?.text || "";
          // apply the text operation to the local content
          const nextText = applyTextOperation(currentText, op);

          // if the text operation does not change the text, do nothing
          if (nextText === currentText) {
            return block;
          }

          // update the local content
          return {
            ...block,
            content: { ...block.content, text: nextText },
          };
        }),
      );
    });

    // live page title while another user is still typing
    socket.on("receive-page-title-live", ({ title: liveTitle, userId }) => {
      // if the user is the same as the user who sent the page title update, do nothing
      if (getUserId(user)?.toString() === userId?.toString()) {
        return;
      }

      // skip autosave to prevent overwriting local edits while another user is still typing
      titleSkipAutosaveRef.current = true;
      // update the local title
      setTitle(liveTitle);
      // update the local page
      setPage((currentPage) => {
        // if the current page is not loaded, do nothing
        if (!currentPage) {
          return currentPage;
        }

        // create a new page with the updated title
        const updatedPage = { ...currentPage, title: liveTitle };
        // notify Workspace that the page is updated
        onPageUpdated(updatedPage);
        return updatedPage;
      });
    });

    // listen for Socket.IO event sent by backend when a block is deleted
    // blockId = deleted block
    socket.on("receive-block-deleted", ({ blockId }) => {
      // set current list of blocks
      setBlocks((prevBlocks) => {
        // create new blocks list
        const newBlocks = [];
        for (const block of prevBlocks) {
          // add this block to new list if it's not the block deleted
          if (block._id !== blockId) {
            newBlocks.push(block);
          }
        }
        return newBlocks;
      });
    });

    // listen for Socket.IO event sent by backend when blocks are reordered
    // blocks = list of blocks after reordering
    socket.on("receive-blocks-reordered", ({ blocks }) => {
      // set React state of current list of blocks
      setBlocks(blocks);
    });

    // listen for Socket.IO event sent by backend when comment threads are updated
    socket.on("receive-comments-updated", ({ threads }) => {
      // load updated threads
      setCommentThreads(threads);
    });

    // listen for Socket.IO event sent by backend when attachments are updated
    socket.on("receive-attachments-updated", ({ attachments }) => {
      // load updated attachments
      setAttachments(attachments);
    });

    // listen for Socket.IO event sent by backend when permissions are updated
    socket.on("receive-permissions-updated", ({ permissions }) => {
      // load updated permissions
      setPermissions(permissions);
    });

    // Update this user's editor permissions immediately when the page owner changes or removes their access
    socket.on("receive-user-page-access-updated", ({ userId, accessRole }) => {
      // get current user ID
      const currentUserId = user?._id || user?.id;

      // ignore role changes intended for another collaborator
      if (currentUserId?.toString() !== userId?.toString()) {
        return;
      }

      // set access role
      // if it's null, default to VIEWER
      setAccessRole(accessRole || "VIEWER");
    });

    // listen for Socket.IO event sent by backend when a user starts typing
    socket.on("receive-typing-started", (data) => {
      // extract user from data
      const user = data.user;

      // update typingUsers React state
      setTypingUsers((prevUsers) => {
        // check if this user is not already typing
        let alreadyTyping = false;

        // loop through every current user
        for (const current of prevUsers) {
          // if this user has the same ID as the user being checked, it means they're already in the typing list
          if (getUserId(current) === getUserId(user)) {
            alreadyTyping = true;
            break;
          }
        }

        // if the user is already in the typing list, just return the existing list
        if (alreadyTyping) {
          return prevUsers;
        }
        // if not, add this user into the typing list
        else {
          return [...prevUsers, user];
        }
      });
    });

    // listen for Socket.IO event sent by backend when a user stops typing
    socket.on("receive-typing-stopped", (data) => {
      // extract user from data
      const user = data.user;

      // update typingUsers React state
      setTypingUsers((prevUsers) => {
        // updated list of typing users
        const newTypingUsers = [];
        for (const current of prevUsers) {
          // push all users that is not the user that stops typing
          if (getUserId(user) !== getUserId(current)) {
            newTypingUsers.push(current);
          }
        }

        return newTypingUsers;
      });
    });

    // listen for Socket.IO event sent by backend when another user moves their cursor inside the page
    socket.on("receive-cursor-moved", (data) => {
      const { user: remoteUser, cursor } = data;

      setRemoteCursors((prevCursors) => {
        const newCursors = [];
        for (const current of prevCursors) {
          if (getUserId(current.user) !== getUserId(remoteUser)) {
            newCursors.push(current);
          }
        }

        newCursors.push({ user: remoteUser, cursor: cursor });

        return newCursors;
      });
    });

    socket.on(
      "receive-page-version-restored",
      ({ page: restoredPage, blocks: restoredBlocks }) => {
        isApplyingRef.current = true;
        setPage(restoredPage);
        setTitle(restoredPage.title);
        setBlocks(restoredBlocks);
        onPageUpdated(restoredPage);
        setCollapsedHeadingIds([]);
        resetHistory({
          title: restoredPage.title,
          blocks: restoredBlocks.map((block) => ({
            ...block,
            content: block.content ? { ...block.content } : {},
          })),
        });
        isApplyingRef.current = false;
      },
    );

    // run these to clean up
    return () => {
      // frontend sends message that they leave the page
      socket.emit("leave-page", { pageId });
      // remove listeners
      socket.off("page-users-updated");
      socket.off("receive-page-updated");
      socket.off("receive-block-created");
      socket.off("receive-block-updated");
      socket.off("receive-block-content-live");
      socket.off("receive-block-text-op");
      socket.off("receive-page-title-live");
      socket.off("receive-block-deleted");
      socket.off("receive-blocks-reordered");
      socket.off("receive-comments-updated");
      socket.off("receive-attachments-updated");
      socket.off("receive-permissions-updated");
      socket.off("receive-user-page-access-updated");
      socket.off("receive-typing-started");
      socket.off("receive-typing-stopped");
      socket.off("receive-cursor-moved");
      socket.off("receive-page-version-restored");
      socket.off("join-page-error");
    };
  }, [socket, pageId, user, onPageUpdated, resetHistory]);

  /**
   * Save new blocks order to MongoDB + Emit to other collaborators through Socket.IO
   * @param: already reorder blocks list
   */
  const saveBlockOrder = useCallback(
    async (reorderedBlocks) => {
      // return a list of [{blockId, order},...]
      const blocksToUpdate = reorderedBlocks.map((block, index) => ({
        blockId: block._id,
        order: index,
      }));

      // call PUT /blocks/page/:pageId/reorder to save new blocks list to backend to update MongoDB
      await api.put(`/blocks/page/${pageId}/reorder`, {
        blocks: blocksToUpdate,
      });

      // tell everyone else inside the page that blocks are reordered
      socket.emit("blocks-reordered", {
        pageId,
        blocks: reorderedBlocks,
      });
    },
    [pageId, socket],
  );

  /**
   * Handle drag ends
   * This function is called when user releases mouse after done dragging
   *
   * dnd kit passes 1 event object containing:
   * active = the block being dragged
   * over = the block being dragged over
   * if block A is dragged onto block B position, then active = A, over = B
   * result: A is where B was at, B and other blocks below gets moved down 1 position
   */
  const handleDragEnd = async ({ active, over }) => {
    // if this user is VIEWER, do nothing
    if (!canEdit || !over || active.id === over.id) {
      return;
    }

    // find old position
    const oldIndex = blocks.findIndex((block) => block._id === active.id);
    // find new position
    const newIndex = blocks.findIndex((block) => block._id === over.id);

    // stop if either sortable ID cannot be found
    if (oldIndex === -1 || newIndex === -1) {
      return;
    }

    // record the history point before reordering blocks
    recordHistoryPoint();

    // get previous blocks
    const previousBlocks = blocks;

    // arrayMove() = helper function to write swap logic
    // before ABCD, C gets moved up front, returns new list: CABD
    // returns new blocks list
    const reorderedBlocks = arrayMove(blocks, oldIndex, newIndex).map(
      // update every block order field
      (block, index) => ({
        ...block,
        order: index,
      }),
    );

    // update React
    setBlocks(reorderedBlocks);

    try {
      // save new block lists in backend
      await saveBlockOrder(reorderedBlocks);
    } catch (error) {
      // restore old ordering if saving fails
      setBlocks(previousBlocks);

      // display error message
      setError(error.response?.data?.message || "Failed to reorder blocks");
    }
  };

  /**
   * useAutosave Hook calls this function after user stops typing title for 800ms
   */
  const savePageTitle = async (newTitle) => {
    if (titleSkipAutosaveRef.current) {
      titleSkipAutosaveRef.current = false;
      return;
    }

    // call PUT /pages/:pageId to update page title
    const res = await api.put(`/pages/${pageId}`, {
      title: newTitle || "Untitled", // "Untitled" in case the user deleted everything
    });

    // render page with updated page title
    setPage(res.data.page);

    // render updated title
    setTitle(res.data.page.title);

    // since Workspace owns the list of pages, when page title changes, Workspace needs to know
    // tell Workspace that this page has a new title, so Workspace can updates the sidebar
    onPageUpdated(res.data.page);

    // update every other collaborators's editor and sidebar
    socket.emit("page-updated", { pageId, page: res.data.page });
  };

  /**
   * Calls this function when user types in title in text box to change title state
   * This function does not save anything, only changes React state immediately in every char. No backend req
   */
  const handleTitleChange = (newTitle) => {
    // update React title state
    setTitle(newTitle);
    // record the history point after changing title because user is typing
    scheduleHistoryPoint();

    // if the socket is not connected, the page ID is not set, or the user is not an editor, do nothing
    if (!socket || !pageId || !canEdit) {
      return;
    }

    // broadcast the page title update to other users
    socket.emit("page-title-live", {
      pageId,
      title: newTitle,
      userId: getUserId(user),
    });
  };

  /**
   * Autosave page title
   * Everytime setTitle() changes title, useAutosave() notices, then it waits 800ms then it calls savePageTitle()
   * Viewers cannot trigger title autosave
   */
  const titleSaveStatus = useAutosave({
    value: title,
    onSave: savePageTitle,
    delay: 800,
    enabled: Boolean(pageId && page && canEdit),
  });

  /**
   * Create a page block
   * Default block = paragraph
   */
  const createBlock = async () => {
    // if this person is viewer, do nothing
    if (!canEdit) {
      return;
    }

    try {
      // record the history point before creating a new block
      recordHistoryPoint();

      // call POST /api/blocks to create new page block
      const res = await api.post("/blocks", {
        pageId,
        type: "paragraph",
        content: { text: "" },
        order: blocks.length, // new block is placed last in order
      });

      // set the list of blocks with the new block is placed last
      setBlocks((prevBlocks) => [...prevBlocks, res.data.block]);

      // frontend sends message to everyone that a block is created
      socket.emit("block-created", { pageId, block: res.data.block });
    } catch (error) {
      // set error message
      setError(error.response?.data?.message || "Failed to create block");
    }
  };

  /**
   * Update a page block
   */
  const updateBlock = useCallback(
    async (blockId, updates) => {
      // if this user is viewer, do nothing
      if (!canEdit) {
        return;
      }

      try {
        // call PUT /api/blocks/:blockId to update block
        const res = await api.put(`/blocks/${blockId}`, updates);

        // set list of blocks
        setBlocks((prevBlocks) =>
          prevBlocks.map((block) =>
            // if this blocks is the block that we just update, update the block from res
            block._id === blockId ? res.data.block : block,
          ),
        );

        // frontend sends message to everyone that a block is updated
        socket.emit("block-updated", { pageId, block: res.data.block });
      } catch (error) {
        // set error message
        setError(error.response?.data?.message || "Failed to update block");

        // throw error again so Block's useAutosave hoook can display its' "Save failed" status
        throw error;
      }
    },
    [canEdit, pageId, socket],
  );

  /**
   * Copy a block
   */
  const copyBlock = async (blockId) => {
    // if this user is viewer, do nothing
    if (!canEdit) {
      return;
    }

    try {
      // record the history point before copying a block
      recordHistoryPoint();

      // call POST /api/blocks/:blockId/copy
      const res = await api.post(`/blocks/${blockId}/copy`);

      // display new list of blocks
      setBlocks((prevBlocks) => [...prevBlocks, res.data.block]);

      // broadcast new block to other collaborators
      socket.emit("block-created", { pageId, block: res.data.block });
    } catch (error) {
      // set error message
      setError(error.response?.data?.message || "Failed to copy block");
    }
  };

  /**
   * Delete a block
   */
  const deleteBlock = async (blockId) => {
    // if this user is viewer, do nothing
    if (!canEdit) {
      return;
    }

    try {
      // record the history point before deleting a block
      recordHistoryPoint();

      // call DELETE /api/blocks/:blockId to delete a block
      await api.delete(`/blocks/${blockId}`);

      // set the list of blocks
      setBlocks((prevBlocks) =>
        // filter block that is not the block we just delete
        prevBlocks.filter((block) => block._id !== blockId),
      );

      // frontend sends message to everyone that a block is deleted
      socket.emit("block-deleted", { pageId, blockId });
    } catch (error) {
      // set error message
      setError(error.response?.data?.message || "Failed to delete block");
    }
  };

  /**
   * Archive a page
   */
  const archivePage = async () => {
    // if this user is not owner, do nothing
    if (!isOwner) {
      return;
    }

    try {
      // call PATCH /api/pages/:pageId/archieve to archive a page
      await api.patch(`/pages/${pageId}/archive`);

      // tell Workspace we archive this page on Editor
      onPageArchive(pageId);
    } catch (error) {
      // set error message
      setError(error.response?.data?.message || "Failed to archive page");
    }
  };

  /**
   * Delete a page
   */
  const deletePage = async () => {
    // if this user is not owner, do nothing
    if (!isOwner) {
      return;
    }

    // confirm user that they want to delete page
    if (
      !window.confirm("Are you sure you want to permanently delete this page?")
    ) {
      return;
    }

    try {
      // call DELETE /api/pages/:pageId to delete page
      await api.delete(`/pages/${pageId}`);

      // tell Workspace we delete this page on Editor
      onPageDeleted(pageId);
    } catch (error) {
      // set error message
      setError(error.response?.data?.message || "Failed to delete page");
    }
  };

  /**
   * Restore a page version
   */
  const restoreVersion = (restoredPage, restoredBlocks) => {
    setPage(restoredPage);
    setTitle(restoredPage.title);
    setBlocks(restoredBlocks);
    onPageUpdated(restoredPage);
    setCollapsedHeadingIds([]);
    resetHistory({
      title: restoredPage.title,
      blocks: restoredBlocks.map((block) => ({
        ...block,
        content: block.content ? { ...block.content } : {},
      })),
    });

    if (socket && pageId && canEdit) {
      socket.emit("page-version-restored", {
        pageId,
        page: restoredPage,
        blocks: restoredBlocks,
      });
    }
  };

  /**
   * Handle page icon change
   */
  const handleIconChange = async (icon) => {
    // if user does not have edit permissions or page ID is not set, do nothing
    if (!canEdit || !pageId) {
      return;
    }

    try {
      const res = await api.put(`/pages/${pageId}`, { icon });

      setPage(res.data.page);
      onPageUpdated(res.data.page);
      socket.emit("page-updated", { pageId, page: res.data.page });
    } catch (error) {
      setError(error.response?.data?.message || "Failed to update page icon");
    }
  };

  /**
   * Handle page cover upload
   */
  const handleCoverUpload = async (file) => {
    // if user does not have edit permissions or page ID is not set, do nothing
    if (!canEdit || !pageId) {
      return;
    }

    try {
      const uploadData = new FormData();
      uploadData.append("file", file);

      const res = await api.patch(`/pages/${pageId}/cover`, uploadData, {
        headers: { "Content-Type": "multipart/form-data" },
      });

      setPage(res.data.page);
      onPageUpdated(res.data.page);
      socket.emit("page-updated", { pageId, page: res.data.page });
    } catch (error) {
      setError(error.response?.data?.message || "Failed to upload page cover");
    }
  };

  /**
   * Handle page cover remove
   */
  const handleCoverRemove = async () => {
    // if user does not have edit permissions or page ID is not set, do nothing
    if (!canEdit || !pageId) {
      return;
    }

    try {
      const res = await api.delete(`/pages/${pageId}/cover`);

      setPage(res.data.page);
      onPageUpdated(res.data.page);
      socket.emit("page-updated", { pageId, page: res.data.page });
    } catch (error) {
      setError(error.response?.data?.message || "Failed to remove page cover");
    }
  };

  /**
   * Open page-level comments
   */
  const openPageComments = () => {
    // clear the selected comment block ID
    setSelectedCommentBlockId(null);
    // open the comments
    setIsCommentsOpen(true);
  };

  /**
   * Open comments attached to one block
   */
  const openBlockComments = (blockId) => {
    // set the selected comment block ID
    setSelectedCommentBlockId(blockId);
    // open the comments
    setIsCommentsOpen(true);
  };

  /**
   * Notify collaborators that the current user started typing
   */
  const emitTypingStarted = () => {
    socket.emit("typing-started", {
      pageId,
      user,
    });
  };

  /**
   * Notify collaborators that the current user stopped typing
   */
  const emitTypingStopped = () => {
    socket.emit("typing-stopped", {
      pageId,
      user,
    });
  };

  /**
   * Broadcast the current user's block and character position
   */
  const emitCursorMoved = (cursor) => {
    socket.emit("cursor-moved", {
      pageId,
      user,
      cursor,
    });
  };

  /**
   * Broadcast live block content on every keystroke (before DB autosave)
   */
  const emitBlockContentLive = useCallback(
    (blockId, { type, content }) => {
      // if the socket is not connected, the page ID is not set, or the user is not an editor, do nothing
      if (!socket || !pageId || !canEdit) {
        return;
      }

      // broadcast the block content live to other users
      socket.emit("block-content-live", {
        pageId,
        blockId,
        type,
        content,
      });
    },
    [canEdit, pageId, socket],
  );

  /**
   * Broadcast OT text operations for same-block concurrent editing
   */
  const emitBlockTextOp = useCallback(
    (blockId, op) => {
      // if the socket is not connected, the page ID is not set, or the user is not an editor, do nothing
      if (!socket || !pageId || !canEdit) {
        return;
      }

      // broadcast the OT text operation to other users
      socket.emit("block-text-op", {
        pageId,
        blockId,
        op,
        userId: getUserId(user),
      });
    },
    [canEdit, pageId, socket, user],
  );

  /**
   * Keep Editor block state aligned with live edits happening inside Block
   */
  const syncBlockInEditor = useCallback(
    (blockId, { type, content }) => {
      setBlocks((prevBlocks) =>
        prevBlocks.map((block) =>
          block._id === blockId ? { ...block, type, content } : block,
        ),
      );
      // record the history point after changing block content because user is typing
      scheduleHistoryPoint();
    },
    [scheduleHistoryPoint],
  );

  /**
   * Let each Block register a handler for incoming OT text operations
   * blockTextOpHandlersRef is a Map that stores the text operation handlers for each block
   * Text operation handler is a function that applies the text operation to the local content
   * Each block has its own text operation handler because each block has its own local content
   */
  const registerBlockTextOpHandler = useCallback((blockId, handler) => {
    // set the text operation handler for the block
    blockTextOpHandlersRef.current.set(blockId, handler);

    // delete the text operation handler when the block is unmounted
    return () => {
      blockTextOpHandlersRef.current.delete(blockId);
    };
  }, []);

  /**
   * Emit the latest comment threads to collaborators currently connected to this page
   */
  const emitCommentsUpdated = (threads) => {
    socket.emit("comments-updated", { pageId, threads });
  };

  /**
   * Emit the latest attachment list to collaborators currently connected to this page
   */
  const emitAttachmentsUpdated = (attachments) => {
    socket.emit("attachments-updated", {
      pageId,
      attachments,
    });
  };

  /**
   * Emit the latest permissions list to collaborators currently connected to this page
   */
  const emitPermissionsUpdated = (permissions) => {
    socket.emit("permissions-updated", {
      pageId,
      permissions,
    });
  };

  /**
   * Emit the latest user page acesss to other collaborators currently connected to this page
   */
  const emitUserPageAccessUpdated = ({ userId, accessRole }) => {
    socket.emit("user-page-access-updated", {
      pageId,
      userId,
      accessRole,
    });
  };

  /**
   * Create a new paragraph block directly after another block
   */
  const createBlockAfter = async (currentBlockId) => {
    // if current user is viewer, do nothing
    if (!canEdit) {
      return;
    }

    try {
      // record the history point before creating a new block
      recordHistoryPoint();

      // get current position of current block inside block list
      const currentIndex = blocks.findIndex(
        (block) => block._id === currentBlockId,
      );
      if (currentIndex === -1) {
        // if block does not exist
        return null;
      }

      // new block must be right after current block
      const newBlockIndex = currentIndex + 1;

      // move every block after the insertion point down 1 position
      const shiftedBlocks = blocks.map((block, index) => {
        // blocks before the insertion point stay the same
        if (index < newBlockIndex) {
          return block;
        }
        // blocks after insertion point move down 1 position
        else {
          return { ...block, order: block.order + 1 };
        }
      });

      // call POST /api/blocks to create new block that has the same indent level as current block
      const res = await api.post("/blocks", {
        pageId,
        type: "paragraph",
        content: {
          text: "",
          indentLevel: blocks[currentIndex].content?.indentLevel || 0,
        },
        order: newBlockIndex,
      });

      // updated list of blocks
      const updatedBlocks = [
        // everything before the insertion point
        ...shiftedBlocks.slice(0, newBlockIndex),

        // the new block
        res.data.block,

        // everything after the insertion point
        ...shiftedBlocks.slice(newBlockIndex),
      ].map((block, index) => ({
        ...block,
        order: index,
      }));

      // update React state
      setBlocks(updatedBlocks);

      // save into db
      await saveBlockOrder(updatedBlocks);

      // notify other users inside the page that a new block was created
      socket.emit("block-created", { pageId, block: res.data.block });

      return res.data.block;
    } catch (error) {
      setError(error.response?.data?.message || "Failed to create block");
    }
  };

  /**
   * Update block indentation level
   */
  const updateBlockIndent = async (blockId, newIndentLevel) => {
    // if this user is viewer, do nothing
    if (!canEdit) {
      return;
    }

    // find the block that should be indented
    const block = blocks.find((currentBlock) => currentBlock._id === blockId);
    if (!block) {
      // if block does not exist, do nothing
      return;
    }

    // record the history point before updating block indentation level
    recordHistoryPoint();

    // update block
    await updateBlock(blockId, {
      content: { ...block.content, indentLevel: newIndentLevel },
    });
  };

  /**
   * Upload a file/image to a block
   */
  const uploadBlockFile = async (blockId, file) => {
    // if current user is viewer, do nothing
    if (!canEdit) {
      return;
    }

    try {
      // record the history point before uploading a file to a block
      recordHistoryPoint();

      // create FormData object to send to backend
      const uploadData = new FormData();

      // attach file
      uploadData.append("file", file);

      // attach page ID
      uploadData.append("pageId", pageId);

      // attach block ID
      uploadData.append("blockId", blockId);

      // send the file to backend with upload data and request headers
      const res = await api.post("/attachments/upload", uploadData, {
        headers: { "Content-Type": "multipart/form-data" },
      });

      // get attachments for the page
      const attachmentsResponse = await api.get(`/attachments/page/${pageId}`);

      // update React state and broadcast the attachments update to other collaborators
      setAttachments(attachmentsResponse.data.attachments);
      socket.emit("attachments-updated", {
        pageId,
        attachments: attachmentsResponse.data.attachments,
      });

      return res.data.attachment;
    } catch (error) {
      setError(
        error.response?.data?.message || "Failed to upload file to block",
      );

      return null;
    }
  };

  /**
   * Persist the history snapshot to the database
   */
  const persistHistorySnapshot = useCallback(
    async (snapshot) => {
      // do nothing if snapshot is missing, user cannot edit, or page is not loaded
      if (!snapshot || !canEdit || !pageId) {
        return;
      }

      // tell editor we are applying undo/redo so autosave and history do not run again
      isApplyingRef.current = true;
      titleSkipAutosaveRef.current = true;

      // keep current blocks before replacing them with snapshot blocks
      const previousBlocks = blocks;
      // rebuild snapshot blocks with correct order numbers
      const orderedBlocks = snapshot.blocks.map((block, index) => ({
        ...block,
        order: index,
      }));
      // store snapshot block ids for quick lookup
      const snapshotIds = new Set(
        orderedBlocks.map((block) => block._id.toString()),
      );
      // store current block ids for quick lookup
      const previousIds = new Set(
        previousBlocks.map((block) => block._id.toString()),
      );

      // update React UI immediately to match the snapshot
      setTitle(snapshot.title);
      setBlocks(orderedBlocks);

      try {
        // save restored title to backend
        const titleResponse = await api.put(`/pages/${pageId}`, {
          title: snapshot.title || "Untitled",
        });

        // update local page state and sidebar
        setPage(titleResponse.data.page);
        onPageUpdated(titleResponse.data.page);
        // tell other collaborators about the title change
        socket.emit("page-updated", {
          pageId,
          page: titleResponse.data.page,
        });

        // delete blocks that existed before undo/redo but are not in the snapshot
        for (const block of previousBlocks) {
          if (!snapshotIds.has(block._id.toString())) {
            await api.delete(`/blocks/${block._id}`);
            socket.emit("block-deleted", { pageId, blockId: block._id });
          }
        }

        // update or recreate blocks from the snapshot
        for (const block of orderedBlocks) {
          if (previousIds.has(block._id.toString())) {
            // block already exists, update its content/type
            const blockResponse = await api.put(`/blocks/${block._id}`, {
              type: block.type,
              content: block.content,
            });

            socket.emit("block-updated", {
              pageId,
              block: blockResponse.data.block,
            });
          } else {
            // block was removed earlier and is coming back on undo, reuse same block id
            const blockResponse = await api.post("/blocks", {
              pageId,
              blockId: block._id,
              type: block.type,
              content: block.content,
              order: block.order,
            });

            socket.emit("block-created", {
              pageId,
              block: blockResponse.data.block,
            });
          }
        }

        // save final block order after all block changes
        await saveBlockOrder(orderedBlocks);
      } catch (error) {
        // show error if undo/redo could not be saved to backend
        setError(error.response?.data?.message || "Failed to apply history");
      } finally {
        // allow autosave and history recording again
        isApplyingRef.current = false;
        titleSkipAutosaveRef.current = false;
      }
    },
    [
      blocks,
      canEdit,
      isApplyingRef,
      onPageUpdated,
      pageId,
      saveBlockOrder,
      socket,
    ],
  );

  /**
   * Performs an undo operation: get the previous snapshot from undo history and applies it (persist it to the database)
   * useCallback because we want to avoid re-creating the function on every render
   */
  const handleUndo = useCallback(async () => {
    // get the previous snapshot from undo history and changes internal history state
    // undo() comes from useEditorHistory() hook
    const previousSnapshot = undo();
    // if there is a previous snapshot, apply it to the editor
    if (previousSnapshot) {
      await persistHistorySnapshot(previousSnapshot);
    }
  }, [persistHistorySnapshot, undo]);

  /**
   * Performs a redo operation: get the next snapshot from redo history and applies it (persist it to the database)
   * useCallback because we want to avoid re-creating the function on every render
   */
  const handleRedo = useCallback(async () => {
    // get the next snapshot from redo history and changes internal history state
    // redo() comes from useEditorHistory() hook
    const nextSnapshot = redo();
    // if there is a next snapshot, apply it to the editor
    if (nextSnapshot) {
      await persistHistorySnapshot(nextSnapshot);
    }
  }, [persistHistorySnapshot, redo]);

  /**
   * Toggles the collapse state of a heading block
   * Adds/removes the heading block ID to/from the collapsedHeadingIds list
   * useCallback because we want to avoid re-creating the function on every render
   */
  const toggleHeadingCollapse = useCallback((headingBlockId) => {
    // if heading block ID is already in the collapsedHeadingIds list, remove it
    setCollapsedHeadingIds((currentIds) => {
      if (currentIds.includes(headingBlockId)) {
        return currentIds.filter((id) => id !== headingBlockId);
      }
      // otherwise, add it to the list
      return [...currentIds, headingBlockId];
    });
  }, []);

  /**
   * Listen for Cmd/Ctrl + Z (undo) and Cmd/Ctrl + Shift + Z (redo) shortcuts
   */
  useEffect(() => {
    // browser passes the event object to the handler
    const handleHistoryShortcut = async (event) => {
      // if current user does not have editor access, do nothing
      if (!canEdit) {
        return;
      }

      // event.metaKey = Command on Mac
      // event.ctrlKey = Ctrl on Windows/Linux
      const isMod = event.metaKey || event.ctrlKey;
      // if the modifier key is not pressed or the key is not Z, it's not Undo/Redo shortcut, do nothing
      if (!isMod || event.key.toLowerCase() !== "z") {
        return;
      }

      // prevent the default browser behavior of the shortcut key
      event.preventDefault();

      // if Shift key is pressed, perform a redo operation
      // otherwise, perform an undo operation
      if (event.shiftKey) {
        await handleRedo();
      } else {
        await handleUndo();
      }
    };

    // add event listener for the shortcut key
    window.addEventListener("keydown", handleHistoryShortcut);

    // cleanup function
    // runs this before this effect runs again
    // remove event listener for the shortcut key
    return () => {
      window.removeEventListener("keydown", handleHistoryShortcut);
    };
  }, [canEdit, handleRedo, handleUndo]);

  /**
   * A serialized representation / signature of the document content
   * The automatic-version timer restarts only when this content signature changes
   */
  const documentVersionSignature = JSON.stringify({
    title,
    blocks: blocks.map((block) => ({
      id: block._id,
      type: block.type,
      content: block.content,
      order: block.order,
    })),
  });

  /**
   * Automatically create a page snapshot after the page has remained unchanged/idle for 2 mins
   * Timer restarts whenever:
   * - title changes
   * - block content changes
   * - block order changes
   * - block is created / deleted
   */
  useEffect(() => {
    // if no page is loaded, no pageId exists or current user is not owner, do nothing
    if (!isPageLoaded || !pageId || !isOwner) {
      return;
    }

    // ignore the 1st page render because when the page first loads from MongoDB, nothing is changed, so no need to create automatic snapshot
    if (!hasPageLoadedRef.current) {
      hasPageLoadedRef.current = true;
      return;
    }

    // create a snapshot of the current page and blocks automatically
    const createAutomaticSnapshot = async () => {
      // if user isn't owner or page isn't loaded, do nothing
      if (!isOwner || !pageId) {
        return;
      }

      try {
        // call POST /api/versions/pages/:pageId to create automatic snapshot
        await api.post(`/versions/pages/${pageId}`, { source: "AUTO" });
      } catch (error) {
        setError(
          error.response?.data?.message ||
            "Failed to create automatic snapshot",
        );
      }
    };

    // start a new timer
    autoVersionTimeoutRef.current = setTimeout(
      () => {
        // create a new automatic snapshot after 2 mins
        createAutomaticSnapshot();
      },
      2 * 60 * 1000,
    );

    // cleanup function
    // runs this before this effect runs again
    // cancel previous timer so multiple timers don't exist at the same time
    return () => {
      if (autoVersionTimeoutRef.current) {
        clearTimeout(autoVersionTimeoutRef.current);
      }
    };
  }, [pageId, documentVersionSignature, isOwner, isPageLoaded]);

  /**
   * While a page is loading, display loading message
   */
  if (!page) {
    return <div>Loading page...</div>;
  }

  // return UI
  return (
    <div className="editor">
      {/* Display the most recent request error */}
      {error && <p className="error">{error}</p>}

      {/* Presence bar: display online collaborators and typing activity */}
      <PresencePanel activeUsers={activeUsers} typingUsers={typingUsers} />

      {/* Page-level editor actions */}
      <EditorToolbar
        isOwner={isOwner}
        canEdit={canEdit}
        onOpenComments={openPageComments}
        onOpenAttachments={() => setIsAttachmentsOpen(true)}
        onOpenVersions={() => setIsVersionModalOpen(true)}
        onOpenShare={() => setIsShareModalOpen(true)}
        onArchivePage={archivePage}
        onDeletePage={deletePage}
      />

      {/* Version history and restoration UI */}
      <VersionModal
        isOpen={isVersionModalOpen}
        onClose={() => setIsVersionModalOpen(false)}
        pageId={pageId}
        currentPage={page} // current page data for version diff feature
        currentBlocks={blocks} // current page blocks for version diff feature
        onRestore={restoreVersion}
      />

      {/* Owner-only page permission management UI */}
      <ShareModal
        pageId={pageId}
        isOpen={isShareModalOpen}
        permissions={permissions}
        onPermissionsChanged={setPermissions}
        onPermissionsUpdated={emitPermissionsUpdated}
        onUserAccessUpdated={emitUserPageAccessUpdated}
        onClose={() => setIsShareModalOpen(false)}
      />

      {/* A panel for page-level or block-level comment threads */}
      <CommentsPanel
        pageId={pageId}
        blockId={selectedCommentBlockId}
        isOpen={isCommentsOpen}
        canEdit={canEdit}
        threads={commentThreads}
        onThreadsChanged={setCommentThreads}
        onCommentsUpdated={emitCommentsUpdated}
        onClose={() => {
          setIsCommentsOpen(false);
          setSelectedCommentBlockId(null);
        }}
      />

      {/* A panel for file upload, download, preview, and deletion */}
      <AttachmentsPanel
        pageId={pageId}
        canEdit={canEdit}
        isOpen={isAttachmentsOpen}
        attachments={attachments}
        onAttachmentsChanged={setAttachments}
        onAttachmentsUpdated={emitAttachmentsUpdated}
        onClose={() => setIsAttachmentsOpen(false)}
      />

      <PageCover
        coverImageUrl={page.coverImageUrl || ""}
        canEdit={canEdit}
        onUploadCover={handleCoverUpload}
        onRemoveCover={handleCoverRemove}
      />

      {/* Editable page icon and title for owners and editors */}
      <div className="editor-title-row">
        <PageIconPicker
          icon={page.icon || ""}
          canEdit={canEdit}
          onIconChange={handleIconChange}
        />

        <input
          className="editor-title"
          value={title}
          onChange={(event) => handleTitleChange(event.target.value)}
          disabled={!canEdit}
          placeholder="Untitled"
        />
      </div>

      {/* Display title autosave state only to users who can edit */}
      {canEdit && (
        <p className="save-status">
          {titleSaveStatus === "saving" && "Saving title..."}
          {titleSaveStatus === "saved" && "Saved"}
          {titleSaveStatus === "error" && "Failed to save title"}
        </p>
      )}

      {/*
       * BlockList owns drag-and-drop rendering
       * Editor still owns block data and API/socket behavior
       */}
      <BlockList
        blocks={blocks}
        collapsedHeadingIds={collapsedHeadingIds}
        highlightBlockId={highlightBlockId}
        onHighlightBlockHandled={onHighlightBlockHandled}
        commentThreads={commentThreads}
        canEdit={canEdit}
        remoteCursors={remoteCursors}
        onDragEnd={handleDragEnd}
        onUpdateBlock={updateBlock}
        onDeleteBlock={deleteBlock}
        onCopyBlock={copyBlock}
        onCreateBlockAfter={createBlockAfter}
        onUpdateIndent={updateBlockIndent}
        onComment={openBlockComments}
        onTypingStarted={emitTypingStarted}
        onTypingStopped={emitTypingStopped}
        onCursorMoved={emitCursorMoved}
        onContentLive={emitBlockContentLive}
        onTextOp={emitBlockTextOp}
        onSyncBlock={syncBlockInEditor}
        onRegisterTextOpHandler={registerBlockTextOpHandler}
        onUploadFile={uploadBlockFile}
        onToggleHeadingCollapse={toggleHeadingCollapse}
      />

      {/* Only owners and editors may create new blocks */}
      {canEdit && (
        <button
          type="button"
          className="add-block-button"
          onClick={createBlock}
        >
          + Add text block
        </button>
      )}
    </div>
  );
};

export default Editor;
