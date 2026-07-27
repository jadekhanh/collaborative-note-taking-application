import { useEffect } from "react";
import socket from "../socket/socket";
import { useAuth } from "./AuthContext";
import { SocketContext } from "./SocketContext";

// create new provider SocketProvider that stores socket and makes the socket available in entire app
// children = App
export const SocketProvider = ({ children }) => {
  // get current user
  const { user } = useAuth();

  // useEffect = run this code after whenever user is renderered
  useEffect(() => {
    const token = localStorage.getItem("token");

    // if user is logged in and has a token, connect to socket
    if (user && token) {
      socket.auth = { token };

      // if socket is not connected, connect to socket
      if (!socket.connected) {
        socket.connect();
      }
    }

    // if user is logged out and socket is connected, disconnect from socket
    if (!user && socket.connected) {
      socket.disconnect();
    }
  }, [user]);

  // return UI
  return (
    // put socket inside socket context
    // SocketProvider stores socket so every child component can use it
    // SocketProvider wraps around the App
    <SocketContext.Provider value={socket}>
      {/* children = App */}
      {children}
    </SocketContext.Provider>
  );
};
