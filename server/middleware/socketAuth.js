const jwt = require("jsonwebtoken");
const User = require("../models/User");

const socketAuth = async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;

    if (!token) {
      return next(new Error("Unauthorized: token not found"));
    }

    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const currentUser = await User.findById(payload.id);

    if (!currentUser) {
      return next(new Error("Unauthorized: user not found"));
    }

    socket.user = currentUser;
    return next();
  } catch (error) {
    return next(new Error("Unauthorized: invalid token"));
  }
};

module.exports = socketAuth;
