/**
 * A socket = one live connection between one browser tab and the server
 * socketHandler tracks active users per page and broadcasts collaboration events
 */

const Page = require("../models/Page");
const socketAuth = require("../middleware/socketAuth");
const {
  canEditPage,
  canViewPage,
  getPageRole,
} = require("../utils/pageAccess");

// stores online users for each page room: pageId -> Map(socketId -> user info)
const activeUsersByPage = new Map();

// Returns the list of users currently online in a page room
const getPageUsers = (pageId) => {
  return Array.from(activeUsersByPage.get(pageId)?.values() || []);
};

// Returns true if this socket joined the page and can edit it
const canEditSocketPage = (socket, pageId) =>
  socket.data.pageId === pageId && canEditPage(socket.data.accessRole);

// Returns true if this socket joined the page and can view it
const canViewSocketPage = (socket, pageId) =>
  socket.data.pageId === pageId && canViewPage(socket.data.accessRole);

// Blocks view-only socket events when user is not in the page room
const rejectUnauthorizedSocketEvent = (socket, pageId) => {
  if (!canViewSocketPage(socket, pageId)) {
    socket.emit("socket-error", {
      message: "You do not have access to this page room",
    });
    return true;
  }

  return false;
};

// Blocks edit socket events when user is not an editor/owner in the page room
const rejectUnauthorizedEditEvent = (socket, pageId) => {
  if (!canEditSocketPage(socket, pageId)) {
    socket.emit("socket-error", {
      message: "Editor access is required for this action",
    });
    return true;
  }

  return false;
};

// Sets up Socket.IO auth, page rooms, and real-time collaboration events
const socketHandler = (io) => {
  // verify JWT before allowing any socket connection
  io.use(socketAuth);

  io.on("connection", (socket) => {
    console.log(`Socket connected: ${socket.user.username} (${socket.id})`);

    // join a page room after checking page access
    socket.on("join-page", async ({ pageId }) => {
      if (!pageId) {
        socket.emit("join-page-error", { message: "pageId is required" });
        return;
      }

      try {
        const page = await Page.findById(pageId);
        if (!page || page.isArchived) {
          socket.emit("join-page-error", { message: "Page not found" });
          return;
        }

        const accessRole = await getPageRole(page, socket.user._id);
        if (!canViewPage(accessRole)) {
          socket.emit("join-page-error", {
            message: "You do not have access to this page",
          });
          return;
        }

        if (socket.data.pageId && socket.data.pageId !== pageId) {
          socket.leave(socket.data.pageId);
          const previousPageUsers = activeUsersByPage.get(socket.data.pageId);
          previousPageUsers?.delete(socket.id);
        }

        socket.join(pageId);
        socket.data.pageId = pageId;
        socket.data.accessRole = accessRole;

        if (!activeUsersByPage.has(pageId)) {
          activeUsersByPage.set(pageId, new Map());
        }

        activeUsersByPage.get(pageId).set(socket.id, {
          socketId: socket.id,
          userId: socket.user._id,
          _id: socket.user._id,
          username: socket.user.username,
          avatarUrl: socket.user.avatarUrl || "",
        });

        io.to(pageId).emit("page-users-updated", {
          pageId,
          users: getPageUsers(pageId),
        });
      } catch (error) {
        socket.emit("join-page-error", {
          message: "Failed to join page room",
        });
      }
    });

    // leave a page room and remove user from presence list
    socket.on("leave-page", ({ pageId }) => {
      if (!pageId) {
        return;
      }

      socket.leave(pageId);

      if (activeUsersByPage.has(pageId)) {
        activeUsersByPage.get(pageId).delete(socket.id);

        io.to(pageId).emit("page-users-updated", {
          pageId,
          users: getPageUsers(pageId),
        });
      }

      if (socket.data.pageId === pageId) {
        socket.data.pageId = null;
        socket.data.accessRole = null;
      }
    });

    // broadcast saved page title/metadata changes to other collaborators
    socket.on("page-updated", ({ pageId, page }) => {
      if (rejectUnauthorizedEditEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-page-updated", { page });
    });

    // broadcast newly created block to other collaborators
    socket.on("block-created", ({ pageId, block }) => {
      if (rejectUnauthorizedEditEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-block-created", { block });
    });

    // broadcast updated block to other collaborators
    socket.on("block-updated", ({ pageId, block }) => {
      if (rejectUnauthorizedEditEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-block-updated", { block });
    });

    // broadcast live block type/content changes before autosave finishes
    socket.on("block-content-live", ({ pageId, blockId, type, content }) => {
      if (rejectUnauthorizedEditEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-block-content-live", {
        blockId,
        type,
        content,
      });
    });

    // broadcast OT text insert/delete operations for same-block editing
    socket.on("block-text-op", ({ pageId, blockId, op, userId }) => {
      if (rejectUnauthorizedEditEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-block-text-op", {
        blockId,
        op,
        userId: socket.user._id.toString(),
      });
    });

    // broadcast live page title typing before autosave finishes
    socket.on("page-title-live", ({ pageId, title }) => {
      if (rejectUnauthorizedEditEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-page-title-live", {
        title,
        userId: socket.user._id.toString(),
      });
    });

    // broadcast deleted block to other collaborators
    socket.on("block-deleted", ({ pageId, blockId }) => {
      if (rejectUnauthorizedEditEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-block-deleted", { blockId });
    });

    // broadcast drag-and-drop block reorder to other collaborators
    socket.on("blocks-reordered", ({ pageId, blocks }) => {
      if (rejectUnauthorizedEditEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-blocks-reordered", { blocks });
    });

    // broadcast restored page version to other collaborators
    socket.on("page-version-restored", ({ pageId, page, blocks }) => {
      if (rejectUnauthorizedEditEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-page-version-restored", {
        page,
        blocks,
      });
    });

    // broadcast updated comment threads to other collaborators
    socket.on("comments-updated", ({ pageId, threads }) => {
      if (rejectUnauthorizedSocketEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-comments-updated", { threads });
    });

    // broadcast updated attachment list to other collaborators
    socket.on("attachments-updated", ({ pageId, attachments }) => {
      if (rejectUnauthorizedSocketEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-attachments-updated", { attachments });
    });

    // broadcast updated page permissions to other collaborators
    socket.on("permissions-updated", ({ pageId, permissions }) => {
      if (rejectUnauthorizedEditEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-permissions-updated", { permissions });
    });

    // broadcast one user's updated page access role to other collaborators
    socket.on("user-page-access-updated", ({ pageId, userId, accessRole }) => {
      if (rejectUnauthorizedEditEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-user-page-access-updated", {
        userId,
        accessRole,
      });
    });

    // broadcast remote cursor position to other collaborators
    socket.on("cursor-moved", ({ pageId, cursor }) => {
      if (rejectUnauthorizedSocketEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-cursor-moved", {
        user: {
          _id: socket.user._id,
          id: socket.user._id,
          username: socket.user.username,
          avatarUrl: socket.user.avatarUrl || "",
        },
        cursor,
      });
    });

    // broadcast typing started indicator to other collaborators
    socket.on("typing-started", ({ pageId }) => {
      if (rejectUnauthorizedSocketEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-typing-started", {
        user: {
          _id: socket.user._id,
          id: socket.user._id,
          username: socket.user.username,
          avatarUrl: socket.user.avatarUrl || "",
        },
      });
    });

    // broadcast typing stopped indicator to other collaborators
    socket.on("typing-stopped", ({ pageId }) => {
      if (rejectUnauthorizedSocketEvent(socket, pageId)) {
        return;
      }

      socket.to(pageId).emit("receive-typing-stopped", {
        user: {
          _id: socket.user._id,
          id: socket.user._id,
          username: socket.user.username,
          avatarUrl: socket.user.avatarUrl || "",
        },
      });
    });

    // remove user from all page rooms when the socket disconnects
    socket.on("disconnect", () => {
      for (const [pageId, usersMap] of activeUsersByPage.entries()) {
        if (usersMap.has(socket.id)) {
          usersMap.delete(socket.id);

          io.to(pageId).emit("page-users-updated", {
            pageId,
            users: getPageUsers(pageId),
          });

          if (usersMap.size === 0) {
            activeUsersByPage.delete(pageId);
          }
        }
      }

      console.log(`Socket disconnected: ${socket.id}`);
    });
  });
};

module.exports = socketHandler;
