# ⚡ Real-Time Chat App

Full-stack real-time chat with Socket.IO, JWT auth, MongoDB, rooms & private DMs.

## Stack
- **Backend**: Node.js, Express, Socket.IO 4, Mongoose
- **Auth**: JWT (jsonwebtoken) + bcryptjs password hashing
- **DB**: MongoDB (local or Atlas)
- **Frontend**: Vanilla JS + Socket.IO client (no framework needed)

## Features
- ✅ JWT authentication (register / login)
- ✅ Multiple chat rooms (#global, #tech, #random, #dev)
- ✅ Private direct messaging (DMs)
- ✅ Online users list (real-time)
- ✅ Typing indicators
- ✅ Message history (last 50 per room, persisted in MongoDB)
- ✅ System join/leave messages

## Setup

### 1. Prerequisites
- Node.js 18+
- MongoDB running locally (`mongod`) or a MongoDB Atlas URI

### 2. Install
```bash
npm install
```

### 3. Configure
```bash
cp .env.example .env
# Edit .env — set MONGO_URI and JWT_SECRET
```

### 4. Run
```bash
# Development (auto-reload)
npm run dev

# Production
npm start
```

Open **http://localhost:3000** — register two accounts in different tabs to test DMs.

## Project Structure
```
chat-app/
├── server.js          # Express + Socket.IO + JWT + MongoDB
├── public/
│   └── index.html     # Full frontend (auth, rooms, DMs, typing)
├── package.json
├── .env.example
└── README.md
```

## Key Architecture Decisions

### JWT over Sessions
JWTs are stateless — no session store needed. The token is stored in `localStorage` on the client and sent in the Socket.IO `handshake.auth` object, where the server verifies it before allowing connection.

### Socket.IO Rooms
Each chat room maps 1:1 to a Socket.IO room name. `socket.join(room)` and `socket.to(room).emit(...)` handle broadcast scoping. DM rooms use a canonical key: `dm:<sortedId1>:<sortedId2>` so both users always reference the same room.

### Message Persistence
Every message is saved to MongoDB before being emitted to the room. On `join_room`, the last 50 messages are fetched and sent to the joining client.

### Typing Indicators
Client emits `typing_start` on input, `typing_stop` after 1.5s of inactivity. Server rebroadcasts to the room, excluding the sender.

## Interview Talking Points
- **Why Socket.IO over raw WebSockets?** Auto-reconnection, rooms/namespaces, fallback transports, event-based API.
- **JWT expiry + refresh?** This uses 7d tokens. Production: short-lived access + refresh token rotation.
- **Scaling to multiple servers?** Add `socket.io-redis` adapter so Socket.IO events are shared across Node instances.
- **Message ordering?** MongoDB `createdAt` + server-side timestamps; clients don't set timestamps.
- **Security?** HTML-escaped on render, JWT verified on every socket connection, bcrypt cost factor 10.
