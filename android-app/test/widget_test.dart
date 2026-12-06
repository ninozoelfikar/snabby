import 'package:flutter_test/flutter_test.dart';
import 'package:snabby_android/domain/models/snabby_models.dart';

void main() {
  test('TransferItem parses JSON accurately', () {
    final item = TransferItem.fromJson({
      'id': 't1',
      'batch_id': 'b1',
      'kind': 'file',
      'filename': 'photo.png',
      'mime_type': 'image/png',
      'size_bytes': 2048,
      'sender_id': 's1',
      'sender_name': 'PC',
      'receiver_id': 'r1',
      'receiver_name': 'HP',
      'status': 'completed',
      'created_at': 1700000000000,
    });
    expect(item.isFile, isTrue);
    expect(item.isImage, isTrue);
    expect(item.sizeBytes, 2048);
  });
}
