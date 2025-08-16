require("dotenv").config();
const express = require("express");
const cors = require("cors");
const Stripe = require("stripe");
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
const admin = require("firebase-admin");

const app = express();
const port = 3000;

app.use(
  cors({
    origin: ["http://localhost:5173", "https://askthreadify.netlify.app"],
    credentials: true,
  })
);

app.use(express.json());

//firebase setup
const decodedKey = Buffer.from(process.env.FB_KEY, "base64").toString("utf8");
const serviceAccount = JSON.parse(decodedKey);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

app.get("/", (req, res) => {
  res.send("Hello World");
});

const uri = `mongodb+srv://${process.env.USER_NAME}:${process.env.USER_PASS}@cluster0.a3sz7ff.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    // await client.connect();

    const postCollections = client.db("forum").collection("posts");
    const userCollections = client.db("forum").collection("users");
    const commentsCollection = client.db("forum").collection("comments");
    const paymentsCollection = client.db("forum").collection("payments");
    const tagsCollection = client.db("forum").collection("tags");
    const announcementCollection = client
      .db("forum")
      .collection("announcements");
    const reportedCommentsCollection = client
      .db("forum")
      .collection("reportedComments");

    // Firebase Token -------------

    const verifyFBToken = async (req, res, next) => {
      const authHeader = req.headers.authorization;
      if (!authHeader) {
        return res.status(401).send({ message: "unauthorized user" });
      }

      const token = authHeader.split(" ")[1];
      if (!token) {
        return res.status(401).send({ message: "unauthorized user" });
      }

      try {
        const decoded = await admin.auth().verifyIdToken(token);
        req.decoded = decoded;
        next();
      } catch (err) {
        return res.status(403).send({ message: "forbidden access error" });
      }
    };

    const verifyAdmin = async (req, res, next) => {
      if (!req.decoded || !req.decoded.email) {
        return res.status(401).send({ message: "unauthorized user" });
      }

      const email = req.decoded.email;
      const query = { email };
      const user = await userCollections.findOne(query);
      if (!user || user.role !== "admin") {
        return res.status(403).send({ message: "forbidden access" });
      }
      next();
    };

    // users CRUD operations-----------------------

    app.post("/users", async (req, res) => {
      const { email } = req.body;
      const { username } = req.body;

      if (!email) {
        return res.status(400).send({ message: "Email is required" });
      }

      const existingUser = await userCollections.findOne({ email });
      const existingUsername = await userCollections.findOne({ username });

      if (existingUser || existingUsername) {
        return res.status(409).send({ message: "User already exists" });
      }

      const userData = req.body;
      const result = await userCollections.insertOne(userData);
      res.send(result);
    });

    app.get("/users", verifyFBToken, async (req, res) => {
      const users = await userCollections.find().toArray();
      res.send(users);
    });

    app.get("/usersManage", verifyFBToken, verifyAdmin, async (req, res) => {
      const search = req.query.search || "";

      let filter = {};
      if (search) {
        filter = {
          username: { $regex: search, $options: "i" },
        };
      }

      try {
        const users = await userCollections.find(filter).toArray();
        res.send(users);
      } catch (error) {
        console.error("Error fetching users:", error);
        res.status(500).send({ message: "Server error fetching users." });
      }
    });

    app.get("/userData", verifyFBToken, async (req, res) => {
      console.log("Query params:", req.query);
      const { email } = req.query;

      const result = await userCollections.findOne({ email });
      console.log("Query result:", result);
      res.send(result);
    });

    app.get("/usersPost", verifyFBToken, async (req, res) => {
      const { email } = req.query;

      const count = await postCollections.countDocuments({
        authorEmail: email,
      });

      res.send(count);
    });
    // Post CRUD operations---------------------------

    app.post("/posts", async (req, res) => {
      const postInfo = req.body;
      console.log("Received POST /posts:", postInfo);

      const result = await postCollections.insertOne(postInfo);
      res.send(result);
    });

    app.get("/posts", async (req, res) => {
      const userEmail = req.query.email;

      let query = {};
      if (userEmail) {
        query = { authorEmail: userEmail };
      }

      const result = await postCollections.find(query).toArray();
      res.send(result);
    });

    app.get("/recentPosts", verifyFBToken, async (req, res) => {
      const email = req.query.email;
      const posts = await postCollections
        .find({ authorEmail: email })
        .sort({ created_at: -1 })
        .toArray();
      res.json(posts);
    });

    //delete post functionality
    app.delete("/posts/:id", async (req, res) => {
      try {
        const id = req.params.id;

        const result = await postCollections.deleteOne({
          _id: new ObjectId(id),
        });

        if (result.deletedCount === 0) {
          return res.status(404).send({ message: "Post not found." });
        }

        res.send({ message: "Post deleted successfully." });
      } catch (error) {
        console.error("Error deleting post:", error);
        res.status(500).send({ message: "Internal server error." });
      }
    });

    app.get("/posts/search", async (req, res) => {
      const searchTag = req.query.tag;

      if (!searchTag) {
        return res
          .status(400)
          .json({ error: "Tag query parameter is required" });
      }

      // Case-insensitive search
      const query = {
        tag: { $regex: new RegExp(searchTag, "i") },
      };

      try {
        const posts = await postCollections.find(query).toArray();
        res.json(posts);
      } catch (error) {
        console.error("Error fetching posts by tag:", error);
        res.status(500).json({ error: "Server error while searching posts" });
      }
    });

    app.get("/AllPosts", async (req, res) => {
      const page = parseInt(req.query.page) || 1;
      const limit = 5;
      const skip = (page - 1) * limit;
      const sortType =
        req.query.sort === "popularity" ? "popularity" : "newest";

      const totalCount = await postCollections.countDocuments();

      const pipeline = [
        {
          $lookup: {
            from: "comments",
            localField: "postTitle",
            foreignField: "postTitle",
            as: "comments",
          },
        },
        {
          $addFields: {
            commentsCount: { $size: "$comments" },
            voteDifference: {
              $subtract: [{ $toInt: "$upVote" }, { $toInt: "$downVote" }],
            },
          },
        },
        {
          $sort:
            sortType === "popularity"
              ? { voteDifference: -1 }
              : { create_at: -1 },
        },
        { $skip: skip },
        { $limit: limit },
        {
          $project: {
            comments: 0,
          },
        },
      ];

      const result = await postCollections.aggregate(pipeline).toArray();
      res.send({ posts: result, totalCount });
    });

    app.get("/posts/:id", async (req, res) => {
      const id = req.params.id;
      const query = { _id: new ObjectId(id) };

      const result = await postCollections.findOne(query);
      res.send(result);
    });

    // Admin user states ------------------------

    app.get("/userCounts", verifyFBToken, verifyAdmin, async (req, res) => {
      const { email } = req.query;
      if (!email) return res.status(400).send({ error: "Email is required" });

      const userPosts = await postCollections.countDocuments({
        authorEmail: email,
      });
      const userComments = await commentsCollection.countDocuments({
        authorEmail: email,
      });

      res.send({ userPosts, userComments });
    });

    app.get("/adminStats", verifyFBToken, verifyAdmin, async (req, res) => {
      const totalPosts = await postCollections.countDocuments();
      const totalComments = await commentsCollection.countDocuments();
      const totalUsers = await userCollections.countDocuments();
      res.send({ totalPosts, totalComments, totalUsers });
    });

    // vote-------------
    app.patch("/posts/:id/vote", async (req, res) => {
      const { type } = req.body; // "upvote" or "downvote"
      const postId = req.params.id;

      if (type !== "upvote" && type !== "downvote") {
        return res.status(400).json({ error: "Invalid vote type." });
      }

      const post = await postCollections.findOne({ _id: new ObjectId(postId) });

      if (!post) {
        return res.status(404).json({ error: "Post not found." });
      }

      const currentUp = parseInt(post.upVote) || 0;
      const currentDown = parseInt(post.downVote) || 0;

      const update =
        type === "upvote"
          ? { $set: { upVote: currentUp + 1 } }
          : { $set: { downVote: currentDown + 1 } };

      await postCollections.updateOne({ _id: new ObjectId(postId) }, update);

      res.send({ message: "Vote updated successfully" });
    });
    // comments----------------

    app.get("/posts/:id/comments", async (req, res) => {
      const comments = await commentsCollection
        .find({ postId: req.params.id })
        .toArray();
      res.send(comments);
    });

    app.post("/posts/:id/comments", async (req, res) => {
      const comment = { ...req.body, postId: req.params.id };
      await commentsCollection.insertOne(comment);
      res.send({ message: "Comment added" });
    });

    // report comment -----------------

    app.post("/comments/report", async (req, res) => {
      const data = req.body;

      const result = await reportedCommentsCollection.insertOne(data);

      res.send(result);
    });

    app.get(
      "/comments/report",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        const result = await reportedCommentsCollection.find().toArray();
        res.send(result);
      }
    );

    app.patch(
      "/comments/report/:id",

      async (req, res) => {
        const reportId = req.params.id;
        const { status } = req.body;

        const result = await reportedCommentsCollection.updateOne(
          { _id: new ObjectId(reportId) },
          { $set: { reportStatus: status } }
        );

        res.send(result);
      }
    );

    // DELETE comment
    app.delete(
      "/comments/:id",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        const commentId = req.params.id;

        const result = await commentsCollection.deleteOne({
          _id: new ObjectId(commentId),
        });

        if (result.deletedCount === 0) {
          return res.status(404).send({ message: "Comment not found" });
        }

        res.send({ message: "Comment deleted successfully" });
      }
    );

    // announcement -------------------

    app.post("/announcements", async (req, res) => {
      const data = req.body;
      const result = await announcementCollection.insertOne(data);
      res.send(result);
    });

    app.get("/announcements", async (req, res) => {
      const result = await announcementCollection
        .find()
        .sort({ createdAt: -1 })
        .toArray();
      res.send(result);
    });

    app.get("/announcements/count", async (req, res) => {
      const count = await announcementCollection.countDocuments();
      res.send({ count });
    });

    // stripe payment -------------

    app.post("/create-payment-intent", async (req, res) => {
      const { email } = req.body;

      const amount = 99 * 100;

      try {
        const paymentIntent = await stripe.paymentIntents.create({
          amount,
          currency: "usd",
          metadata: { integration_check: "accept_a_payment", email },
        });

        res.send({ clientSecret: paymentIntent.client_secret });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    app.post("/payments", async (req, res) => {
      const paymentData = req.body;
      paymentData.createdAt = new Date();

      const result = await paymentsCollection.insertOne(paymentData);
      res.send(result);
    });

    // after payment action-----------

    app.patch("/users/:email/membership", async (req, res) => {
      const { badge } = req.body;
      const email = req.params.email;

      const result = await userCollections.updateOne(
        { email },
        { $set: { badge } }
      );
      res.send(result);
    });

    // tags section -------------------

    app.post("/tags", async (req, res) => {
      const tags = req.body;
      const result = await tagsCollection.insertOne(tags);
      res.send(result);
    });

    app.get("/tags", async (req, res) => {
      const result = await tagsCollection.find().toArray();
      res.send(result);
    });

    // Make and Remove admin --------------------

    app.patch("/users/admin/:id", async (req, res) => {
      const id = req.params.id;

      try {
        const result = await userCollections.updateOne(
          { _id: new ObjectId(id) },
          { $set: { role: "admin" } }
        );

        if (result.modifiedCount === 0) {
          return res
            .status(404)
            .send({ message: "User not found or already admin." });
        }

        res.send({ message: "User promoted to admin successfully." });
      } catch (error) {
        console.error("Error promoting user to admin:", error);
        res.status(500).send({ message: "Server error making user admin." });
      }
    });

    app.patch("/users/remove-admin/:id", async (req, res) => {
      const id = req.params.id;

      try {
        const result = await userCollections.updateOne(
          { _id: new ObjectId(id) },
          { $set: { role: "user" } }
        );

        if (result.modifiedCount === 0) {
          return res
            .status(404)
            .send({ message: "User not found or already user." });
        }

        res.send({ message: "Admin role removed successfully." });
      } catch (error) {
        console.error("Error removing admin role:", error);
        res.status(500).send({ message: "Server error removing admin." });
      }
    });
  } catch (err) {
    console.error("Error connecting to MongoDB:", err);
  } finally {
    // Don't close the client if you want to keep server alive
    // await client.close();
  }
}

run().catch(console.dir);

app.listen(port, () => {
  console.log(`Server is running on http://localhost:${port}`);
});
