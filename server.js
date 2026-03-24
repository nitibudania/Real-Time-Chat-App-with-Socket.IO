const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const cors = require("cors");
require("dotenv").config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*", methods: ["GET", "POST"] },
});

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

// ─── MongoDB Connection ───────────────────────────────────────────────────────
mongoose
  .connect(process.env.MONGO_URI || "mongodb://localhost:27017/chatapp")
  .then(() => console.log("✅ MongoDB connected"))
  .catch((err) => console.error("❌ MongoDB error:", err));

// ─── Models ───────────────────────────────────────────────────────────────────
const userSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true, trim: true },
  password: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
});
userSchema.pre("save", async function () {
  if (this.isModified("password"))
    this.password = await bcrypt.hash(this.password, 10);
});
const User = mongoose.model("User", userSchema);

const messageSchema = new mongoose.Schema({
  sender: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  senderName: String,
  room: { type: String, required: true }, // "global", "room:<name>", "dm:<userId1>-<userId2>"
  content: { type: String, required: true },
  type: { type: String, enum: ["text", "system"], default: "text" },
  createdAt: { type: Date, default: Date.now },
});
const Message = mongoose.model("Message", messageSchema);

// ─── Auth Helpers ─────────────────────────────────────────────────────────────
const JWT_SECRET = process.env.JWT_SECRET || "supersecretkey_change_in_prod";
const signToken = (userId) =>
  jwt.sign({ userId }, JWT_SECRET, { expiresIn: "7d" });

const authMiddleware = (req, res, next) => {
  const token = req.headers.authorization?.split(" ")[1];
  if (!token) return res.status(401).json({ error: "No token provided" });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: "Invalid token" });
  }
};

// ─── REST Routes ──────────────────────────────────────────────────────────────
app.post("/api/register", async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password)
      return res.status(400).json({ error: "Username and password required" });
    if (password.length < 6)
      return res
        .status(400)
        .json({ error: "Password must be at least 6 characters" });

    const user = await User.create({ username, password });
    const token = signToken(user._id);
    res.status(201).json({ token, username: user.username, userId: user._id });
  } catch (err) {
    if (err.code === 11000)
      return res.status(409).json({ error: "Username already taken" });
    res.status(500).json({ error: "Server error" });
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const { username, password } = req.body;
    const user = await User.findOne({ username });
    if (!user || !(await bcrypt.compare(password, user.password)))
      return res.status(401).json({ error: "Invalid credentials" });

    const token = signToken(user._id);
    res.json({ token, username: user.username, userId: user._id });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

app.get("/api/messages/:room", authMiddleware, async (req, res) => {
  try {
    const messages = await Message.find({ room: req.params.room })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    res.json(messages.reverse());
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

app.get("/api/users", authMiddleware, async (req, res) => {
  try {
    const users = await User.find({}, "username _id").lean();
    res.json(users);
  } catch {
    res.status(500).json({ error: "Server error" });
  }
});

// ─── Socket.IO Auth Middleware ────────────────────────────────────────────────
const onlineUsers = new Map(); // socketId -> { userId, username }

io.use((socket, next) => {
  const token = socket.handshake.auth.token;
  if (!token) return next(new Error("Authentication error"));
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    socket.userId = decoded.userId;
    next();
  } catch {
    next(new Error("Authentication error"));
  }
});

// ─── Socket.IO Events ─────────────────────────────────────────────────────────
io.on("connection", async (socket) => {
  let username = "Unknown";
  try {
    const user = await User.findById(socket.userId, "username");
    username = user?.username || "Unknown";
  } catch {}

  onlineUsers.set(socket.id, { userId: socket.userId, username });
  console.log(`🟢 ${username} connected [${socket.id}]`);

  // Broadcast updated online list
  io.emit("online_users", Array.from(onlineUsers.values()));

  // ── Join a room ──────────────────────────────────────────────────────────
  socket.on("join_room", async ({ room }) => {
    socket.join(room);
    console.log(`📌 ${username} joined room: ${room}`);

    // Send room history
    const history = await Message.find({ room })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    socket.emit("room_history", { room, messages: history.reverse() });

    // Notify room
    const sysMsg = await Message.create({
      sender: socket.userId,
      senderName: "System",
      room,
      content: `${username} joined the room`,
      type: "system",
    });
    io.to(room).emit("system_message", sysMsg);
  });

  // ── Leave a room ─────────────────────────────────────────────────────────
  socket.on("leave_room", async ({ room }) => {
    socket.leave(room);
    const sysMsg = await Message.create({
      sender: socket.userId,
      senderName: "System",
      room,
      content: `${username} left the room`,
      type: "system",
    });
    io.to(room).emit("system_message", sysMsg);
  });

  // ── Send message to a room ────────────────────────────────────────────────
  socket.on("send_message", async ({ room, content }) => {
    if (!content?.trim()) return;
    try {
      const message = await Message.create({
        sender: socket.userId,
        senderName: username,
        room,
        content: content.trim(),
      });
      io.to(room).emit("new_message", message);
    } catch (err) {
      socket.emit("error", { message: "Failed to send message" });
    }
  });

  // ── Private / DM messaging ────────────────────────────────────────────────
  socket.on("send_dm", async ({ toUserId, content }) => {
    if (!content?.trim()) return;
    // Canonical room name: sorted IDs joined with "-"
    const dmRoom = ["dm", ...[socket.userId, toUserId].sort()].join(":");
    try {
      const message = await Message.create({
        sender: socket.userId,
        senderName: username,
        room: dmRoom,
        content: content.trim(),
      });
      // Emit to both sender and recipient sockets
      const recipientSockets = [...onlineUsers.entries()]
        .filter(([, u]) => u.userId.toString() === toUserId.toString())
        .map(([sid]) => sid);

      io.to(socket.id).emit("new_dm", { ...message.toObject(), dmRoom });
      recipientSockets.forEach((sid) => {
        io.to(sid).emit("new_dm", { ...message.toObject(), dmRoom });
      });
    } catch {
      socket.emit("error", { message: "Failed to send DM" });
    }
  });

  // ── Typing indicators ─────────────────────────────────────────────────────
  socket.on("typing_start", ({ room }) => {
    socket.to(room).emit("user_typing", { username, room });
  });
  socket.on("typing_stop", ({ room }) => {
    socket.to(room).emit("user_stop_typing", { username, room });
  });

  // ── Disconnect ────────────────────────────────────────────────────────────
  socket.on("disconnect", () => {
    onlineUsers.delete(socket.id);
    io.emit("online_users", Array.from(onlineUsers.values()));
    console.log(`🔴 ${username} disconnected`);
  });
});

// ─── Start Server ─────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
