const mongoose = require('mongoose');

/**
 * Подписка, как в Instagram (19.12.2026, вместо взаимных друзей F2).
 *
 * Одна запись — «followerId подписана на followingId». Согласие второй стороны
 * не нужно, заявок нет. Взаимная подписка — две записи. Отписка и
 * «удалить подписчицу» удаляют запись совсем.
 */
const followSchema = new mongoose.Schema(
  {
    followerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    followingId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

followSchema.index({ followerId: 1, followingId: 1 }, { unique: true });
followSchema.index({ followingId: 1, createdAt: -1 });
followSchema.index({ followerId: 1, createdAt: -1 });

module.exports = mongoose.model('Follow', followSchema);
