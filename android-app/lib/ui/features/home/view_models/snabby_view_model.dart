import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart';
import 'package:open_filex/open_filex.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:web_socket_channel/web_socket_channel.dart';
import '../../../../data/services/discovery_service.dart';
import '../../../../data/services/snabby_api_service.dart';
import '../../../../domain/models/snabby_models.dart';

class SnabbyViewModel extends ChangeNotifier {
  SnabbyViewModel({
    DiscoveryService? discoveryService,
    NativeBridgeService? nativeBridge,
  })  : _discovery = discoveryService ?? DiscoveryService(),
        _native = nativeBridge ?? NativeBridgeService();

  final DiscoveryService _discovery;
  final NativeBridgeService _native;

  SnabbyApiService? _api;
  WebSocketChannel? _ws;
  StreamSubscription<dynamic>? _wsSub;
  Timer? _pingTimer;
  Timer? _reconnectTimer;

  String deviceId = '';
  String deviceName = 'Android';
  String? deviceToken;
  String? baseUrl;
  String? hostname;
  String? hostnameUrl;
  String? tailscaleUrl;

  bool isDiscovering = true;
  bool isConnected = false;
  bool isAuthorized = true;
  bool isDark = false;
  bool autoAccept = true;
  bool autoDownload = true;

  String? statusMessage;
  String? lastError;

  List<PeerDevice> peers = const [];
  String selectedTargetId = 'broadcast';
  List<File> stagedFiles = const [];
  List<TransferItem> history = const [];
  bool isLoadingHistory = false;
  String historyFilter = 'all';

  final Map<String, ActiveTransferProgress> activeTransfers = {};
  final Map<String, List<Map<String, dynamic>>> _pendingBatches = {};

  TransferItem? latestIncomingText;
  IncomingOffer? incomingOffer;

  bool get isPaired => deviceToken != null && deviceToken!.isNotEmpty;

  Future<void> init() async {
    final prefs = await SharedPreferences.getInstance();
    deviceId = prefs.getString('snabby_device_id') ?? _genUuid();
    await prefs.setString('snabby_device_id', deviceId);

    deviceName = prefs.getString('snabby_device_name') ?? 'Android HP';
    deviceToken = prefs.getString('snabby_device_token');
    baseUrl = prefs.getString('snabby_last_url');
    hostnameUrl = prefs.getString('snabby_hostname_url');
    tailscaleUrl = prefs.getString('snabby_tailscale_url');
    isDark = prefs.getBool('snabby_dark') ?? false;
    autoAccept = prefs.getBool('snabby_auto_accept') ?? true;
    autoDownload = prefs.getBool('snabby_auto_download') ?? true;
    notifyListeners();

    _native.listenShareIntents(_handleSharePayload);
    final initialShare = await _native.getInitialShare();
    if (initialShare != null) {
      _handleSharePayload(initialShare);
    }

    await autoConnect();
  }

  String _genUuid() {
    final r = Random.secure();
    final bytes = List<int>.generate(16, (_) => r.nextInt(256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
  }

  void _handleSharePayload(Map<String, dynamic> payload) {
    final kind = payload['kind']?.toString();
    if (kind == 'files' && payload['paths'] is List) {
      final added = <File>[];
      for (final p in (payload['paths'] as List)) {
        final f = File(p.toString());
        if (f.existsSync()) added.add(f);
      }
      if (added.isNotEmpty) {
        stagedFiles = [...stagedFiles, ...added];
        statusMessage = '${added.length} file dari Share siap dikirim.';
        notifyListeners();
      }
    } else if (kind == 'text' && payload['text'] != null) {
      final sharedText = payload['text'].toString().trim();
      if (sharedText.isNotEmpty && isConnected) {
        sendText(sharedText);
      }
    }
  }

  Future<void> autoConnect({String? manualUrl}) async {
    isDiscovering = true;
    lastError = null;
    notifyListeners();

    try {
      ServerEndpoint? found;
      if (manualUrl != null && manualUrl.trim().isNotEmpty) {
        final clean = manualUrl.trim().replaceAll(RegExp(r'/+$'), '');
        found = await _discovery.discoverServer(lastUrl: clean);
      } else {
        found = await _discovery.discoverServer(
          lastUrl: baseUrl,
          hostnameUrl: hostnameUrl,
          tailscaleUrl: tailscaleUrl,
        );
      }

      if (found == null) {
        isDiscovering = false;
        isConnected = false;
        lastError =
            'PC Snabby belum ditemukan di Wi-Fi. Pastikan PC menyala di Wi-Fi yang sama, atau pindai QR Pairing 1x.';
        notifyListeners();
        return;
      }

      baseUrl = found.baseUrl;
      hostname = found.hostname;
      if (found.hostnameUrl != null) hostnameUrl = found.hostnameUrl;
      if (found.tailscaleUrl != null) tailscaleUrl = found.tailscaleUrl;

      final prefs = await SharedPreferences.getInstance();
      await prefs.setString('snabby_last_url', baseUrl!);
      if (hostnameUrl != null) {
        await prefs.setString('snabby_hostname_url', hostnameUrl!);
      }
      if (tailscaleUrl != null) {
        await prefs.setString('snabby_tailscale_url', tailscaleUrl!);
      }

      _api = SnabbyApiService(baseUrl: baseUrl!, deviceToken: deviceToken);
      final authStatus = await _api!.getAuthStatus();
      isAuthorized = authStatus['authorized'] == true;
      isDiscovering = false;
      notifyListeners();

      if (isAuthorized) {
        _connectWebSocket();
        await loadHistory();
      } else {
        lastError =
            'Akses dikunci oleh PC. Pindai QR Pairing 1x dari menu Hubungkan di PC.';
        notifyListeners();
      }
    } catch (e) {
      isDiscovering = false;
      isConnected = false;
      lastError = 'Gagal terhubung ke PC Snabby.';
      notifyListeners();
    }
  }

  Future<bool> claimPairingFromQr(String rawQr) async {
    try {
      String? code;
      String? targetUrl;
      String? hostUrl;
      String? tsUrl;

      final trimmed = rawQr.trim();
      if (trimmed.startsWith('{')) {
        final data = jsonDecode(trimmed) as Map<String, dynamic>;
        code = data['code']?.toString();
        targetUrl = data['url']?.toString();
        hostUrl = data['host']?.toString();
        tsUrl = data['ts']?.toString();
      } else if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        final uri = Uri.parse(trimmed);
        targetUrl = '${uri.scheme}://${uri.authority}';
        code = uri.queryParameters['pair'];
      }

      if (targetUrl == null) {
        lastError = 'Format QR Snabby tidak dikenali.';
        notifyListeners();
        return false;
      }

      final cleanUrl = targetUrl.replaceAll(RegExp(r'/+$'), '');
      if (code != null && code.isNotEmpty) {
        final tempApi = SnabbyApiService(baseUrl: cleanUrl);
        final res = await tempApi.claimPairing(
          code: code,
          deviceId: deviceId,
          deviceName: deviceName,
        );
        deviceToken = res['deviceToken']?.toString();
        baseUrl = (res['primaryUrl'] ?? cleanUrl).toString();
        hostnameUrl = (res['hostnameUrl'] ?? hostUrl)?.toString();
        tailscaleUrl = (res['tailscaleUrl'] ?? tsUrl)?.toString();

        final prefs = await SharedPreferences.getInstance();
        if (deviceToken != null) {
          await prefs.setString('snabby_device_token', deviceToken!);
        }
        await prefs.setString('snabby_last_url', baseUrl!);
        if (hostnameUrl != null) {
          await prefs.setString('snabby_hostname_url', hostnameUrl!);
        }
        if (tailscaleUrl != null) {
          await prefs.setString('snabby_tailscale_url', tailscaleUrl!);
        }
        statusMessage = 'Perangkat berhasil dipasangkan permanen!';
      } else {
        baseUrl = cleanUrl;
        final prefs = await SharedPreferences.getInstance();
        await prefs.setString('snabby_last_url', baseUrl!);
      }

      await autoConnect(manualUrl: baseUrl);
      return isAuthorized;
    } catch (e) {
      lastError = e.toString().replaceFirst('Exception: ', '');
      notifyListeners();
      return false;
    }
  }

  void _connectWebSocket() {
    _disconnectWs();
    if (baseUrl == null) return;
    final wsBase = baseUrl!.replaceFirst('http://', 'ws://').replaceFirst('https://', 'wss://');
    final tokenQuery = (deviceToken != null && deviceToken!.isNotEmpty)
        ? '?token=${Uri.encodeQueryComponent(deviceToken!)}'
        : '';
    final wsUri = Uri.parse('$wsBase/ws$tokenQuery');

    try {
      _ws = WebSocketChannel.connect(wsUri);
      isConnected = true;
      lastError = null;
      notifyListeners();

      _ws!.sink.add(jsonEncode({
        'type': 'register',
        'id': deviceId,
        'name': deviceName,
        'deviceType': 'phone',
      }));

      _pingTimer = Timer.periodic(const Duration(seconds: 20), (_) {
        try {
          _ws?.sink.add(jsonEncode({'type': 'ping'}));
        } catch (_) {}
      });

      _wsSub = _ws!.stream.listen(
        (raw) => _onWsMessage(raw.toString()),
        onError: (_) => _scheduleReconnect(),
        onDone: _scheduleReconnect,
      );
    } catch (_) {
      _scheduleReconnect();
    }
  }

  void _disconnectWs() {
    _pingTimer?.cancel();
    _reconnectTimer?.cancel();
    _wsSub?.cancel();
    try {
      _ws?.sink.close();
    } catch (_) {}
    _ws = null;
  }

  void _scheduleReconnect() {
    isConnected = false;
    notifyListeners();
    _reconnectTimer?.cancel();
    _reconnectTimer = Timer(const Duration(seconds: 3), () {
      if (isAuthorized && baseUrl != null) {
        _connectWebSocket();
      }
    });
  }

  void _onWsMessage(String raw) {
    try {
      final msg = jsonDecode(raw) as Map<String, dynamic>;
      final type = msg['type']?.toString();

      if (type == 'registered' || type == 'peers:update') {
        final rawPeers = (msg['peers'] as List? ?? []);
        peers = rawPeers
            .map((e) => PeerDevice.fromJson(Map<String, dynamic>.from(e as Map)))
            .where((p) => p.id != deviceId)
            .toList();
        if (selectedTargetId != 'broadcast' &&
            !peers.any((p) => p.id == selectedTargetId)) {
          selectedTargetId = 'broadcast';
        }
        notifyListeners();
        return;
      }

      if (type == 'transfer:offer') {
        final files = (msg['files'] as List? ?? [])
            .map((e) => TransferItem.fromJson(Map<String, dynamic>.from(e as Map)))
            .toList();
        final offer = IncomingOffer(
          batchId: (msg['batchId'] ?? '').toString(),
          senderId: (msg['senderId'] ?? '').toString(),
          senderName: (msg['senderName'] ?? 'Perangkat').toString(),
          files: files,
        );
        if (autoAccept) {
          respondIncoming(offer, true);
        } else {
          incomingOffer = offer;
          notifyListeners();
        }
        return;
      }

      if (type == 'transfer:response') {
        final batchId = (msg['batchId'] ?? '').toString();
        if (msg['accepted'] == true) {
          _startBatchUpload(batchId);
        } else {
          _pendingBatches.remove(batchId);
          statusMessage = 'Pengiriman ditolak oleh penerima.';
          notifyListeners();
        }
        return;
      }

      if (type == 'transfer:progress') {
        final id = (msg['id'] ?? '').toString();
        activeTransfers[id] = ActiveTransferProgress(
          id: id,
          filename: (msg['filename'] ?? 'file').toString(),
          percent: (msg['percent'] is num) ? (msg['percent'] as num).toInt() : 0,
          speedBps: (msg['speedBps'] is num) ? (msg['speedBps'] as num).toInt() : 0,
          status: 'uploading',
        );
        notifyListeners();
        return;
      }

      if (type == 'transfer:completed') {
        final rec = TransferItem.fromJson(
          Map<String, dynamic>.from(msg['transfer'] as Map),
        );
        activeTransfers[rec.id] = ActiveTransferProgress(
          id: rec.id,
          filename: rec.filename,
          percent: 100,
          speedBps: 0,
          status: 'completed',
        );
        notifyListeners();
        loadHistory();
        if (rec.senderId != deviceId &&
            (rec.receiverId == deviceId || rec.receiverId == 'broadcast') &&
            autoDownload) {
          downloadAndSave(rec);
        }
        return;
      }

      if (type == 'transfer:text') {
        final rec = TransferItem.fromJson(
          Map<String, dynamic>.from(msg['transfer'] as Map),
        );
        if (rec.senderId != deviceId) {
          latestIncomingText = rec;
          statusMessage = 'Teks masuk dari ${rec.senderName}';
        }
        notifyListeners();
        loadHistory();
        return;
      }

      if (type == 'transfer:cancelled' ||
          type == 'transfer:deleted' ||
          type == 'transfer:cleared') {
        loadHistory();
      }
    } catch (_) {}
  }

  void respondIncoming(IncomingOffer offer, bool accepted) {
    incomingOffer = null;
    _ws?.sink.add(jsonEncode({
      'type': 'transfer:respond',
      'batchId': offer.batchId,
      'senderId': offer.senderId,
      'accepted': accepted,
      'transferIds': offer.files.map((f) => f.id).toList(),
    }));
    statusMessage = accepted ? 'Menerima file masuk...' : 'File masuk ditolak.';
    notifyListeners();
  }

  void selectTarget(String id) {
    selectedTargetId = id;
    notifyListeners();
  }

  Future<void> pickFiles() async {
    final result = await FilePicker.platform.pickFiles(allowMultiple: true);
    if (result == null) return;
    final picked = result.paths
        .whereType<String>()
        .map((p) => File(p))
        .where((f) => f.existsSync())
        .toList();
    if (picked.isNotEmpty) {
      stagedFiles = [...stagedFiles, ...picked];
      notifyListeners();
    }
  }

  void removeStagedAt(int index) {
    if (index < 0 || index >= stagedFiles.length) return;
    final copy = [...stagedFiles];
    copy.removeAt(index);
    stagedFiles = copy;
    notifyListeners();
  }

  void clearStaged() {
    stagedFiles = const [];
    notifyListeners();
  }

  Future<void> sendStagedFiles() async {
    if (_api == null || stagedFiles.isEmpty) return;
    final filesToSend = [...stagedFiles];
    final target = peers.where((p) => p.id == selectedTargetId).firstOrNull;
    final receiverId = target?.id ?? 'broadcast';
    final receiverName = target?.name ?? 'Semua Perangkat';

    try {
      final metaList = <Map<String, dynamic>>[];
      for (final f in filesToSend) {
        final stat = await f.stat();
        final name = f.path.split(Platform.pathSeparator).last;
        metaList.add({'name': name, 'size': stat.size, 'type': 'application/octet-stream'});
      }

      final res = await _api!.initFileBatch(
        senderId: deviceId,
        senderName: deviceName,
        receiverId: receiverId,
        receiverName: receiverName,
        files: metaList,
      );

      final batchId = res['batchId'].toString();
      final transfers = (res['transfers'] as List);
      final queue = <Map<String, dynamic>>[];
      for (int i = 0; i < transfers.length && i < filesToSend.length; i++) {
        queue.add({
          'id': transfers[i]['id'].toString(),
          'file': filesToSend[i],
        });
      }
      _pendingBatches[batchId] = queue;
      stagedFiles = const [];
      notifyListeners();

      if (res['autoAccepted'] == true) {
        await _startBatchUpload(batchId);
      } else {
        statusMessage = 'Menunggu persetujuan $receiverName...';
        notifyListeners();
      }
    } catch (e) {
      lastError = e.toString().replaceFirst('Exception: ', '');
      notifyListeners();
    }
  }

  Future<void> _startBatchUpload(String batchId) async {
    final queue = _pendingBatches.remove(batchId);
    if (queue == null || _api == null) return;
    for (final item in queue) {
      final id = item['id'] as String;
      final file = item['file'] as File;
      final name = file.path.split(Platform.pathSeparator).last;
      final startedAt = DateTime.now();
      try {
        await _api!.uploadFileStreaming(
          transferId: id,
          file: file,
          onProgress: (sent, total) {
            final sec = max(0.05, DateTime.now().difference(startedAt).inMilliseconds / 1000.0);
            final pct = total > 0 ? ((sent / total) * 100).round().clamp(0, 100) : 0;
            activeTransfers[id] = ActiveTransferProgress(
              id: id,
              filename: name,
              percent: pct,
              speedBps: (sent / sec).round(),
              status: 'uploading',
            );
            notifyListeners();
          },
        );
        activeTransfers[id] = ActiveTransferProgress(
          id: id,
          filename: name,
          percent: 100,
          speedBps: 0,
          status: 'completed',
        );
        notifyListeners();
      } catch (e) {
        statusMessage = 'Gagal mengirim $name';
        notifyListeners();
      }
    }
    statusMessage = 'Semua file selesai dikirim.';
    notifyListeners();
    await loadHistory();
  }

  Future<void> sendText(String text) async {
    if (_api == null || text.trim().isEmpty) return;
    final target = peers.where((p) => p.id == selectedTargetId).firstOrNull;
    try {
      await _api!.sendText(
        text: text.trim(),
        senderId: deviceId,
        senderName: deviceName,
        receiverId: target?.id ?? 'broadcast',
        receiverName: target?.name ?? 'Semua Perangkat',
      );
      statusMessage = 'Teks berhasil dikirim.';
      notifyListeners();
      await loadHistory();
    } catch (e) {
      lastError = e.toString().replaceFirst('Exception: ', '');
      notifyListeners();
    }
  }

  Future<void> loadHistory() async {
    if (_api == null || !isAuthorized) return;
    isLoadingHistory = true;
    notifyListeners();
    try {
      history = await _api!.fetchHistory(kind: historyFilter);
    } catch (_) {}
    isLoadingHistory = false;
    notifyListeners();
  }

  void setHistoryFilter(String filter) {
    historyFilter = filter;
    loadHistory();
  }

  Future<void> downloadAndSave(TransferItem item, {bool openAfter = false}) async {
    if (_api == null) return;
    try {
      statusMessage = 'Mengunduh ${item.filename}...';
      notifyListeners();
      final tempFile = await _api!.downloadToTemp(item);
      final savedLocation = await _native.saveToDownloads(
        sourcePath: tempFile.path,
        filename: item.filename,
        mimeType: item.mimeType,
      );
      statusMessage = 'Tersimpan di $savedLocation';
      notifyListeners();
      if (openAfter) {
        await OpenFilex.open(tempFile.path);
      }
    } catch (e) {
      lastError = 'Gagal mengunduh ${item.filename}';
      notifyListeners();
    }
  }

  Future<void> deleteTransfer(String id) async {
    if (_api == null) return;
    try {
      await _api!.deleteTransfer(id);
      await loadHistory();
    } catch (_) {}
  }

  void dismissIncomingText() {
    latestIncomingText = null;
    notifyListeners();
  }

  Future<void> updateDeviceName(String nextName) async {
    final clean = nextName.trim();
    if (clean.isEmpty) return;
    deviceName = clean;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('snabby_device_name', clean);
    _ws?.sink.add(jsonEncode({'type': 'rename', 'name': clean}));
    statusMessage = 'Nama perangkat diperbarui.';
    notifyListeners();
  }

  Future<void> setAutoAccept(bool value) async {
    autoAccept = value;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool('snabby_auto_accept', value);
    notifyListeners();
  }

  Future<void> setAutoDownload(bool value) async {
    autoDownload = value;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool('snabby_auto_download', value);
    notifyListeners();
  }

  Future<void> toggleTheme() async {
    isDark = !isDark;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool('snabby_dark', isDark);
    notifyListeners();
  }

  void clearStatusMessage() {
    statusMessage = null;
  }

  @override
  void dispose() {
    _disconnectWs();
    super.dispose();
  }
}
