const mongoose = require('mongoose');

/**
 * Лайк поста ленты (UPDATES-PLAN H8, решение Анны 26.10: «❤️ N», как
 * реакции в Telegram, комментариев нет). Одна участница — один лайк на пост;
 * счётчик хранится в FeedPost.likeCount.
 */
const feedLikeSchema = new mongoose.Schema(
  {
    postId: { type: mongoose.Schema.Types.ObjectId, ref: 'FeedPost', required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  },
  { timestamps: true }
);

feedLikeSchema.index({ postId: 1, userId: 1 }, { unique: true });

module.exports = mongoose.model('FeedLike', feedLikeSchema);
