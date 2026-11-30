import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:just_audio/just_audio.dart';
import '../../../core/constants/app_spacing.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../player/providers/player_provider.dart';
import '../../player/services/audio_service.dart';
import '../models/club_month.dart';

/// Блок «Подкасты Анны» во вкладке «Разборы» (UPDATES-PLAN PD, 30.11.2026).
///
/// Стоит сразу под частями разбора, без отдельного экрана: строки в том же
/// стиле карточек, что BookPartsList, но отличаются подписью «ПОДКАСТ · дата»
/// и контурной кнопкой. Тап по строке — играет прямо здесь (через общий
/// ChitatelAudioHandler: фон, локскрин, наушники), у играющего подкаста под
/// названием полоса прогресса. Повторный тап — пауза.
///
/// Прогресс разбора подкасты не трогают. Новые (до 7 дней) — бейдж «НОВЫЙ».
class ClubPodcastsSection extends ConsumerWidget {
  const ClubPodcastsSection({
    super.key,
    required this.club,
    this.coverImageUrl,
  });

  final ClubMonth club;
  final String? coverImageUrl;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (club.podcasts.isEmpty) return const SizedBox.shrink();
    final handler = ref.watch(audioHandlerProvider);
    final now = DateTime.now();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SizedBox(height: 28),
        Row(
          children: [
            Text('Подкасты Анны', style: AppTypography.sectionHeader),
            const SizedBox(width: 12),
            const Expanded(
              child: Divider(height: 1, thickness: 1, color: AppColors.coldGray),
            ),
          ],
        ),
        const SizedBox(height: 12),
        StreamBuilder<String?>(
          stream: handler.podcastIdStream,
          initialData: handler.currentPodcastId,
          builder: (context, snap) {
            final activeId = snap.data;
            return Column(
              children: club.podcasts
                  .map((p) => _PodcastRow(
                        podcast: p,
                        isNew: p.isNew(now),
                        isActive: p.id == activeId,
                        onTap: () => _toggle(context, handler, p),
                      ))
                  .toList(growable: false),
            );
          },
        ),
      ],
    );
  }

  Future<void> _toggle(
    BuildContext context,
    ChitatelAudioHandler handler,
    ClubPodcast p,
  ) async {
    try {
      await handler.loadPodcast(
        clubMonthId: club.id,
        podcastId: p.id,
        title: p.title,
        durationSeconds: p.durationSeconds,
        coverImageUrl: coverImageUrl,
      );
    } catch (_) {
      if (!context.mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Не получилось включить подкаст. Проверьте интернет'),
        ),
      );
    }
  }
}

class _PodcastRow extends ConsumerWidget {
  const _PodcastRow({
    required this.podcast,
    required this.isNew,
    required this.isActive,
    required this.onTap,
  });

  final ClubPodcast podcast;
  final bool isNew;
  final bool isActive;
  final VoidCallback onTap;

  static const _months = [
    'ЯНВАРЯ', 'ФЕВРАЛЯ', 'МАРТА', 'АПРЕЛЯ', 'МАЯ', 'ИЮНЯ',
    'ИЮЛЯ', 'АВГУСТА', 'СЕНТЯБРЯ', 'ОКТЯБРЯ', 'НОЯБРЯ', 'ДЕКАБРЯ',
  ];

  String get _label {
    final d = podcast.publishedAt?.toLocal();
    if (d == null) return 'ПОДКАСТ';
    return 'ПОДКАСТ · ${d.day} ${_months[d.month - 1]}';
  }

  static String _duration(int seconds) {
    if (seconds <= 0) return '';
    final totalMinutes = (seconds / 60).round();
    final hours = totalMinutes ~/ 60;
    final minutes = totalMinutes % 60;
    if (hours == 0) return '${totalMinutes < 1 ? 1 : totalMinutes} мин';
    if (minutes == 0) return '$hours ч';
    return '$hours ч $minutes мин';
  }

  static String _clock(Duration d) {
    final h = d.inHours;
    final m = (d.inMinutes % 60).toString().padLeft(h > 0 ? 2 : 1, '0');
    final s = (d.inSeconds % 60).toString().padLeft(2, '0');
    return h > 0 ? '$h:$m:$s' : '$m:$s';
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final handler = ref.watch(audioHandlerProvider);

    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(AppSpacing.radiusCard),
      child: Container(
        margin: const EdgeInsets.only(bottom: 8),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        decoration: BoxDecoration(
          color: isActive ? AppColors.surfaceLight : AppColors.cardBackground,
          borderRadius: BorderRadius.circular(AppSpacing.radiusCard),
          boxShadow: AppColors.cardShadow,
        ),
        child: StreamBuilder<PlayerState>(
          stream: handler.playerStateStream,
          builder: (context, snap) {
            final st = snap.data;
            final playing = isActive &&
                st != null &&
                st.playing &&
                st.processingState != ProcessingState.completed;
            final loading = isActive &&
                st != null &&
                (st.processingState == ProcessingState.loading ||
                    st.processingState == ProcessingState.buffering);
            return Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    _leading(playing: playing, loading: loading),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Flexible(
                                child: Text(
                                  _label,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: AppTypography.microBold.copyWith(
                                    color: AppColors.terracotta,
                                    letterSpacing: 0.5,
                                  ),
                                ),
                              ),
                              if (isNew) ...[
                                const SizedBox(width: 6),
                                _newBadge(),
                              ],
                            ],
                          ),
                          const SizedBox(height: 2),
                          Text(
                            podcast.title,
                            style: AppTypography.bodyMedium,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 12),
                    Text(
                      _duration(podcast.durationSeconds),
                      style: AppTypography.caption,
                    ),
                  ],
                ),
                if (isActive) _progress(handler),
              ],
            );
          },
        ),
      ),
    );
  }

  Widget _leading({required bool playing, required bool loading}) {
    // Играет / на паузе после старта — закрашенный круг; не начат — контур.
    final filled = isActive;
    return Container(
      width: 40,
      height: 40,
      decoration: BoxDecoration(
        color: filled ? AppColors.terracotta : Colors.transparent,
        shape: BoxShape.circle,
        border: filled
            ? null
            : Border.all(color: AppColors.terracotta, width: 1.5),
      ),
      child: loading
          ? const Padding(
              padding: EdgeInsets.all(11),
              child: CircularProgressIndicator(
                strokeWidth: 2,
                color: Colors.white,
              ),
            )
          : Icon(
              playing ? Icons.pause : Icons.play_arrow,
              size: 22,
              color: filled ? Colors.white : AppColors.terracotta,
            ),
    );
  }

  Widget _newBadge() {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: AppColors.terracotta,
        borderRadius: BorderRadius.circular(5),
      ),
      child: Text(
        'НОВЫЙ',
        style: AppTypography.microBold.copyWith(
          color: Colors.white,
          letterSpacing: 0.4,
          fontSize: 10,
        ),
      ),
    );
  }

  Widget _progress(ChitatelAudioHandler handler) {
    return Padding(
      padding: const EdgeInsets.only(left: 52, top: 10),
      child: StreamBuilder<Duration>(
        stream: handler.positionStream,
        builder: (context, snap) {
          final pos = snap.data ?? Duration.zero;
          final total = handler.duration ??
              Duration(seconds: podcast.durationSeconds);
          final totalMs = total.inMilliseconds;
          final value = totalMs > 0
              ? (pos.inMilliseconds / totalMs).clamp(0.0, 1.0)
              : 0.0;
          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SliderTheme(
                data: SliderTheme.of(context).copyWith(
                  trackHeight: 4,
                  thumbShape:
                      const RoundSliderThumbShape(enabledThumbRadius: 6),
                  overlayShape:
                      const RoundSliderOverlayShape(overlayRadius: 12),
                  activeTrackColor: AppColors.terracotta,
                  inactiveTrackColor: AppColors.beige,
                  thumbColor: AppColors.terracotta,
                ),
                child: SizedBox(
                  height: 20,
                  child: Slider(
                    value: value.toDouble(),
                    onChanged: totalMs > 0
                        ? (v) => handler.seek(
                              Duration(milliseconds: (v * totalMs).round()),
                            )
                        : null,
                  ),
                ),
              ),
              Text(
                '${_clock(pos)} из ${_clock(total)}',
                style: AppTypography.caption.copyWith(fontSize: 11.5),
              ),
            ],
          );
        },
      ),
    );
  }
}
