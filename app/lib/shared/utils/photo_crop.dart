import 'dart:io';

import 'package:image_cropper/image_cropper.dart';
import '../../core/theme/app_colors.dart';

/// Выбор зоны фото перед загрузкой (23.12.2026) — то же окно, что у аватара
/// (edit_profile_screen): нативный кроппер TOCropViewController на iOS и
/// uCrop на Android. Без него лента показывала середину высокого фото
/// (рамка 4:5..1.91:1, `FeedPost.aspectRatio`), а полка — середину под 2:3.
///
/// Возвращает путь к обрезанному файлу; null — закрыла окно, не подтвердив.
/// Ошибка кроппера пробрасывается — экран сам покажет сообщение.

class _Ratio implements CropAspectRatioPresetData {
  const _Ratio(this.x, this.y, this.name);

  final int x;
  final int y;

  @override
  final String name;

  @override
  (int, int)? get data => (x, y);
}

/// Рамки ленты: все помещаются в 4:5..1.91:1, поэтому в ленте фото видно
/// целиком, ничего не срезается. Первая — 4:5, как в Instagram.
const _feed45 = _Ratio(4, 5, '4:5');
const List<CropAspectRatioPresetData> _feedRatios = [
  _feed45,
  _Ratio(1, 1, '1:1'),
  _Ratio(4, 3, '4:3'),
  _Ratio(16, 9, '16:9'),
];

/// Фото в ленту, в историю и фото дня серии: рамка 4:5, можно сменить на
/// 1:1, 4:3 или 16:9, двигать и увеличивать.
Future<String?> cropFeedPhoto(String path) async {
  final cropped = await ImageCropper().cropImage(
    sourcePath: path,
    // iOS начинает с этой рамки; Android — с initAspectRatio (явная рамка в
    // uCrop прячет выбор пропорций).
    aspectRatio: Platform.isIOS ? const CropAspectRatio(ratioX: 4, ratioY: 5) : null,
    compressFormat: ImageCompressFormat.jpg,
    compressQuality: 85,
    uiSettings: [
      IOSUiSettings(
        title: 'Фото',
        aspectRatioPresets: _feedRatios,
        aspectRatioLockEnabled: true,
        resetAspectRatioEnabled: false,
        rotateButtonsHidden: true,
        doneButtonTitle: 'Готово',
        cancelButtonTitle: 'Отмена',
      ),
      AndroidUiSettings(
        toolbarTitle: 'Фото',
        toolbarColor: AppColors.background,
        toolbarWidgetColor: AppColors.textPrimary,
        backgroundColor: AppColors.background,
        activeControlsWidgetColor: AppColors.terracotta,
        aspectRatioPresets: _feedRatios,
        initAspectRatio: _feed45,
        lockAspectRatio: false,
        hideBottomControls: false,
      ),
    ],
  );
  return cropped?.path;
}

/// Фото своей книги на полку: рамка обложки 2:3, как на полке.
Future<String?> cropShelfCover(String path) async {
  final cropped = await ImageCropper().cropImage(
    sourcePath: path,
    aspectRatio: const CropAspectRatio(ratioX: 2, ratioY: 3),
    compressFormat: ImageCompressFormat.jpg,
    compressQuality: 85,
    uiSettings: [
      IOSUiSettings(
        title: 'Обложка книги',
        aspectRatioLockEnabled: true,
        resetAspectRatioEnabled: false,
        aspectRatioPickerButtonHidden: true,
        rotateButtonsHidden: true,
        doneButtonTitle: 'Готово',
        cancelButtonTitle: 'Отмена',
      ),
      AndroidUiSettings(
        toolbarTitle: 'Обложка книги',
        toolbarColor: AppColors.background,
        toolbarWidgetColor: AppColors.textPrimary,
        backgroundColor: AppColors.background,
        activeControlsWidgetColor: AppColors.terracotta,
        lockAspectRatio: true,
        hideBottomControls: true,
      ),
    ],
  );
  return cropped?.path;
}
