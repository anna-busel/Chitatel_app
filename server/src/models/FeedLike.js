const mongoose = require('mongoose');

/**
 * Реакция на пост ленты (UPDATES-PLAN H8; 23.12.2026 — смайлы, как в чате
 * клуба, вместо одного ❤️). Одна участница — одна реакция на пост, другая
 * заменяет прежнюю; общий счётчик реакций — FeedPost.likeCount. Записи без
 * emoji (до 23.12) считаются ❤️.
 */
const feedLikeSchema = new mongoose.Schema(
  {
    postId: { type: mongoose.Schema.Types.ObjectId, ref: 'FeedPost', required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    emoji: { type: String, default: '❤️' },
  },
  { timestamps: true }
);

feedLikeSchema.index({ postId: 1, userId: 1 }, { unique: true });

module.exports = mongoose.model('FeedLike', feedLikeSchema);
