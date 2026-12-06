class ServerEndpoint {
  const ServerEndpoint({
    required this.baseUrl,
    required this.hostname,
    required this.serverId,
    this.hostnameUrl,
    this.tailscaleUrl,
  });

  final String baseUrl;
  final String hostname;
  final String serverId;
  final String? hostnameUrl;
  final String? tailscaleUrl;
}

class PeerDevice {
  const PeerDevice({
    required this.id,
    required this.name,
    required this.type,
    required this.ip,
  });

  final String id;
  final String name;
  final String type;
  final String ip;

  factory PeerDevice.fromJson(Map<String, dynamic> json) {
    return PeerDevice(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? 'Perangkat').toString(),
      type: (json['type'] ?? 'desktop').toString(),
      ip: (json['ip'] ?? '').toString(),
    );
  }
}

class TransferItem {
  const TransferItem({
    required this.id,
    required this.batchId,
    required this.kind,
    required this.filename,
    required this.mimeType,
    required this.sizeBytes,
    required this.senderId,
    required this.senderName,
    required this.receiverId,
    required this.receiverName,
    required this.status,
    required this.createdAt,
    this.textContent,
  });

  final String id;
  final String batchId;
  final String kind;
  final String filename;
  final String mimeType;
  final int sizeBytes;
  final String senderId;
  final String senderName;
  final String receiverId;
  final String receiverName;
  final String status;
  final int createdAt;
  final String? textContent;

  bool get isFile => kind == 'file';
  bool get isImage =>
      isFile &&
      RegExp(r'^image/(png|jpeg|webp|gif)$', caseSensitive: false)
          .hasMatch(mimeType);

  factory TransferItem.fromJson(Map<String, dynamic> json) {
    return TransferItem(
      id: (json['id'] ?? '').toString(),
      batchId: (json['batch_id'] ?? '').toString(),
      kind: (json['kind'] ?? 'file').toString(),
      filename: (json['filename'] ?? 'file').toString(),
      mimeType: (json['mime_type'] ?? 'application/octet-stream').toString(),
      sizeBytes: (json['size_bytes'] is num)
          ? (json['size_bytes'] as num).toInt()
          : 0,
      senderId: (json['sender_id'] ?? '').toString(),
      senderName: (json['sender_name'] ?? 'Perangkat').toString(),
      receiverId: (json['receiver_id'] ?? 'broadcast').toString(),
      receiverName: (json['receiver_name'] ?? 'Semua Perangkat').toString(),
      status: (json['status'] ?? 'pending').toString(),
      createdAt: (json['created_at'] is num)
          ? (json['created_at'] as num).toInt()
          : 0,
      textContent: json['text_content']?.toString(),
    );
  }
}

class ActiveTransferProgress {
  const ActiveTransferProgress({
    required this.id,
    required this.filename,
    required this.percent,
    required this.speedBps,
    required this.status,
  });

  final String id;
  final String filename;
  final int percent;
  final int speedBps;
  final String status;
}

class IncomingOffer {
  const IncomingOffer({
    required this.batchId,
    required this.senderId,
    required this.senderName,
    required this.files,
  });

  final String batchId;
  final String senderId;
  final String senderName;
  final List<TransferItem> files;
}
