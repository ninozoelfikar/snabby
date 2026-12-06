import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../pair/views/qr_pair_screen.dart';
import '../../../core/snabby_theme.dart';
import '../view_models/snabby_view_model.dart';

class SnabbyHomeScreen extends StatefulWidget {
  const SnabbyHomeScreen({super.key, required this.vm});

  final SnabbyViewModel vm;

  @override
  State<SnabbyHomeScreen> createState() => _SnabbyHomeScreenState();
}

class _SnabbyHomeScreenState extends State<SnabbyHomeScreen> {
  int _tabIndex = 0;
  final TextEditingController _textController = TextEditingController();
  final TextEditingController _nameController = TextEditingController();
  final TextEditingController _manualUrlController = TextEditingController();

  @override
  void initState() {
    super.initState();
    _nameController.text = widget.vm.deviceName;
    widget.vm.addListener(_onVmChanged);
  }

  void _onVmChanged() {
    if (!mounted) return;
    if (_nameController.text.isEmpty && widget.vm.deviceName.isNotEmpty) {
      _nameController.text = widget.vm.deviceName;
    }
    if (widget.vm.statusMessage != null) {
      final msg = widget.vm.statusMessage!;
      widget.vm.clearStatusMessage();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(msg), duration: const Duration(seconds: 2)),
      );
    }
    if (widget.vm.incomingOffer != null) {
      final offer = widget.vm.incomingOffer!;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || widget.vm.incomingOffer == null) return;
        showDialog<void>(
          context: context,
          barrierDismissible: false,
          builder: (ctx) => AlertDialog(
            title: const Text('File Masuk'),
            content: Text(
              '${offer.senderName} ingin mengirim ${offer.files.length} file.',
            ),
            actions: [
              TextButton(
                onPressed: () {
                  Navigator.pop(ctx);
                  widget.vm.respondIncoming(offer, false);
                },
                child: const Text('Tolak'),
              ),
              ElevatedButton(
                onPressed: () {
                  Navigator.pop(ctx);
                  widget.vm.respondIncoming(offer, true);
                },
                child: const Text('Terima'),
              ),
            ],
          ),
        );
      });
    }
  }

  @override
  void dispose() {
    widget.vm.removeListener(_onVmChanged);
    _textController.dispose();
    _nameController.dispose();
    _manualUrlController.dispose();
    super.dispose();
  }

  String _fmtBytes(int bytes) {
    if (bytes < 1024) return '$bytes B';
    if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
    if (bytes < 1024 * 1024 * 1024) {
      return '${(bytes / (1024 * 1024)).toStringAsFixed(2)} MB';
    }
    return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(2)} GB';
  }

  Future<void> _openQrScanner() async {
    final scanned = await Navigator.of(context).push<String>(
      MaterialPageRoute(builder: (_) => const QrPairScreen()),
    );
    if (scanned != null && scanned.isNotEmpty) {
      await widget.vm.claimPairingFromQr(scanned);
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.vm,
      builder: (context, _) {
        final vm = widget.vm;
        return Scaffold(
          appBar: AppBar(
            title: Row(
              children: [
                Image.asset('assets/snabby-logo.png', height: 32),
                const SizedBox(width: 10),
                Container(
                  width: 10,
                  height: 10,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: vm.isConnected
                        ? SnabbyColors.mint
                        : (vm.isDiscovering
                            ? SnabbyColors.lemon
                            : SnabbyColors.danger),
                  ),
                ),
              ],
            ),
            actions: [
              IconButton(
                tooltip: 'Cari PC Otomatis',
                onPressed: () => vm.autoConnect(),
                icon: const Icon(Icons.radar),
              ),
              IconButton(
                tooltip: 'Pindai QR Pairing 1x',
                onPressed: _openQrScanner,
                icon: const Icon(Icons.qr_code_scanner),
              ),
              IconButton(
                tooltip: 'Ganti Tema',
                onPressed: vm.toggleTheme,
                icon: Icon(vm.isDark ? Icons.light_mode : Icons.dark_mode),
              ),
            ],
          ),
          body: IndexedStack(
            index: _tabIndex,
            children: [
              _buildRadarTab(vm),
              _buildHistoryTab(vm),
              _buildConnectTab(vm),
            ],
          ),
          bottomNavigationBar: NavigationBar(
            selectedIndex: _tabIndex,
            onDestinationSelected: (idx) {
              setState(() => _tabIndex = idx);
              if (idx == 1) vm.loadHistory();
            },
            destinations: const [
              NavigationDestination(
                icon: Icon(Icons.send_rounded),
                label: 'Kirim',
              ),
              NavigationDestination(
                icon: Icon(Icons.history_rounded),
                label: 'Riwayat',
              ),
              NavigationDestination(
                icon: Icon(Icons.settings_rounded),
                label: 'Setelan',
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildRadarTab(SnabbyViewModel vm) {
    return RefreshIndicator(
      onRefresh: () => vm.autoConnect(),
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (vm.isDiscovering)
            const Card(
              child: Padding(
                padding: EdgeInsets.all(16),
                child: Row(
                  children: [
                    SizedBox(
                      width: 20,
                      height: 20,
                      child: CircularProgressIndicator(strokeWidth: 2.5),
                    ),
                    SizedBox(width: 12),
                    Expanded(
                      child: Text(
                        'Mencari PC Snabby di jaringan secara otomatis...',
                        style: TextStyle(fontWeight: FontWeight.w700),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          if (!vm.isDiscovering && vm.lastError != null)
            Card(
              color: const Color(0xFFFFE1E1),
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      vm.lastError!,
                      style: const TextStyle(
                        color: Color(0xFF1B1530),
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 10),
                    Row(
                      children: [
                        ElevatedButton.icon(
                          onPressed: () => vm.autoConnect(),
                          icon: const Icon(Icons.refresh),
                          label: const Text('Cari Ulang'),
                        ),
                        const SizedBox(width: 8),
                        OutlinedButton.icon(
                          onPressed: _openQrScanner,
                          icon: const Icon(Icons.qr_code_scanner),
                          label: const Text('Scan QR 1x'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          if (vm.latestIncomingText != null)
            Card(
              color: const Color(0xFFFFF0A8),
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            'Teks masuk dari ${vm.latestIncomingText!.senderName}',
                            style: const TextStyle(
                              fontWeight: FontWeight.w800,
                              color: Color(0xFF1B1530),
                            ),
                          ),
                        ),
                        IconButton(
                          tooltip: 'Tutup',
                          onPressed: vm.dismissIncomingText,
                          icon: const Icon(Icons.close, color: Color(0xFF1B1530)),
                        ),
                      ],
                    ),
                    SelectableText(
                      vm.latestIncomingText!.textContent ?? '',
                      style: const TextStyle(color: Color(0xFF1B1530)),
                    ),
                    const SizedBox(height: 10),
                    ElevatedButton.icon(
                      onPressed: () {
                        Clipboard.setData(
                          ClipboardData(
                            text: vm.latestIncomingText!.textContent ?? '',
                          ),
                        );
                        ScaffoldMessenger.of(context).showSnackBar(
                          const SnackBar(content: Text('Teks disalin ke papan klip.')),
                        );
                      },
                      icon: const Icon(Icons.copy),
                      label: const Text('Salin Teks'),
                    ),
                  ],
                ),
              ),
            ),
          const SizedBox(height: 8),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Perangkat Tujuan (${vm.peers.length + 1} aktif)',
                    style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16),
                  ),
                  const SizedBox(height: 10),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      ChoiceChip(
                        label: const Text('Semua Perangkat'),
                        selected: vm.selectedTargetId == 'broadcast',
                        onSelected: (_) => vm.selectTarget('broadcast'),
                      ),
                      ...vm.peers.map(
                        (p) => ChoiceChip(
                          label: Text(p.name),
                          selected: vm.selectedTargetId == p.id,
                          onSelected: (_) => vm.selectTarget(p.id),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text(
                    'Kirim File',
                    style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16),
                  ),
                  const SizedBox(height: 10),
                  ElevatedButton.icon(
                    onPressed: vm.isConnected ? vm.pickFiles : null,
                    icon: const Icon(Icons.attach_file),
                    label: const Text('Pilih Foto, Video, atau Dokumen'),
                  ),
                  if (vm.stagedFiles.isNotEmpty) ...[
                    const SizedBox(height: 12),
                    ...vm.stagedFiles.asMap().entries.map((entry) {
                      final idx = entry.key;
                      final f = entry.value;
                      final name = f.path.split(Platform.pathSeparator).last;
                      return ListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        title: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis),
                        trailing: IconButton(
                          tooltip: 'Hapus',
                          icon: const Icon(Icons.close),
                          onPressed: () => vm.removeStagedAt(idx),
                        ),
                      );
                    }),
                    const SizedBox(height: 8),
                    ElevatedButton.icon(
                      onPressed: vm.sendStagedFiles,
                      icon: const Icon(Icons.send),
                      label: Text('Kirim ${vm.stagedFiles.length} File Sekarang'),
                    ),
                  ],
                  const Divider(height: 28),
                  const Text(
                    'Kirim Teks atau Tautan',
                    style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15),
                  ),
                  const SizedBox(height: 4),
                  const Text(
                    'Tempel tautan atau catatan singkat di bawah',
                    style: TextStyle(fontSize: 12),
                  ),
                  const SizedBox(height: 8),
                  TextField(
                    controller: _textController,
                    maxLines: 2,
                    decoration: const InputDecoration(
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 10),
                  OutlinedButton.icon(
                    onPressed: vm.isConnected
                        ? () async {
                            final text = _textController.text.trim();
                            if (text.isEmpty) return;
                            await vm.sendText(text);
                            _textController.clear();
                          }
                        : null,
                    icon: const Icon(Icons.send_rounded),
                    label: const Text('Kirim Teks'),
                  ),
                ],
              ),
            ),
          ),
          if (vm.activeTransfers.isNotEmpty) ...[
            const SizedBox(height: 12),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'Transfer Berlangsung',
                      style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16),
                    ),
                    const SizedBox(height: 10),
                    ...vm.activeTransfers.values.map(
                      (tr) => Padding(
                        padding: const EdgeInsets.only(bottom: 10),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    tr.filename,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(fontWeight: FontWeight.w700),
                                  ),
                                ),
                                Text('${tr.percent}%'),
                              ],
                            ),
                            const SizedBox(height: 6),
                            LinearProgressIndicator(value: tr.percent / 100.0),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildHistoryTab(SnabbyViewModel vm) {
    if (vm.isLoadingHistory) {
      return const Center(child: CircularProgressIndicator());
    }
    return RefreshIndicator(
      onRefresh: vm.loadHistory,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
            child: Row(
              children: [
                ChoiceChip(
                  label: const Text('Semua'),
                  selected: vm.historyFilter == 'all',
                  onSelected: (_) => vm.setHistoryFilter('all'),
                ),
                const SizedBox(width: 8),
                ChoiceChip(
                  label: const Text('File'),
                  selected: vm.historyFilter == 'file',
                  onSelected: (_) => vm.setHistoryFilter('file'),
                ),
                const SizedBox(width: 8),
                ChoiceChip(
                  label: const Text('Teks'),
                  selected: vm.historyFilter == 'text',
                  onSelected: (_) => vm.setHistoryFilter('text'),
                ),
              ],
            ),
          ),
          Expanded(
            child: vm.history.isEmpty
                ? const Center(child: Text('Belum ada riwayat transfer.'))
                : ListView.builder(
                    padding: const EdgeInsets.all(16),
                    itemCount: vm.history.length,
                    itemBuilder: (context, idx) {
                      final item = vm.history[idx];
                      return Card(
                        margin: const EdgeInsets.only(bottom: 10),
                        child: ListTile(
                          title: Text(
                            item.isFile ? item.filename : (item.textContent ?? 'Teks'),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontWeight: FontWeight.w700),
                          ),
                          subtitle: Text(
                            '${item.senderName} ke ${item.receiverName} • ${_fmtBytes(item.sizeBytes)}',
                          ),
                          trailing: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              if (item.isFile && item.status == 'completed')
                                IconButton(
                                  tooltip: 'Unduh & Buka',
                                  icon: const Icon(Icons.download_rounded),
                                  onPressed: () => vm.downloadAndSave(item, openAfter: true),
                                )
                              else if (!item.isFile)
                                IconButton(
                                  tooltip: 'Salin teks',
                                  icon: const Icon(Icons.copy_rounded),
                                  onPressed: () {
                                    Clipboard.setData(
                                      ClipboardData(text: item.textContent ?? ''),
                                    );
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      const SnackBar(content: Text('Teks disalin.')),
                                    );
                                  },
                                ),
                              IconButton(
                                tooltip: 'Hapus',
                                icon: const Icon(Icons.delete_outline),
                                onPressed: () => vm.deleteTransfer(item.id),
                              ),
                            ],
                          ),
                        ),
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }

  Widget _buildConnectTab(SnabbyViewModel vm) {
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Koneksi Otomatis (Zero-QR)',
                  style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16),
                ),
                const SizedBox(height: 8),
                Text('Status: ${vm.isConnected ? "Terhubung ke ${vm.hostname ?? "PC"}" : "Belum terhubung"}'),
                Text('Alamat aktif: ${vm.baseUrl ?? "-"}'),
                Text('Status Pairing: ${vm.isPaired ? "Terpercaya Permanen" : "Belum dipasangkan"}'),
                const SizedBox(height: 12),
                Row(
                  children: [
                    ElevatedButton.icon(
                      onPressed: () => vm.autoConnect(),
                      icon: const Icon(Icons.radar),
                      label: const Text('Cari Otomatis'),
                    ),
                    const SizedBox(width: 8),
                    OutlinedButton.icon(
                      onPressed: _openQrScanner,
                      icon: const Icon(Icons.qr_code_scanner),
                      label: const Text('Scan QR 1x'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Identitas Perangkat',
                  style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16),
                ),
                const SizedBox(height: 4),
                const Text('Nama yang tampil di radar PC'),
                const SizedBox(height: 8),
                TextField(
                  controller: _nameController,
                  decoration: const InputDecoration(border: OutlineInputBorder()),
                ),
                const SizedBox(height: 10),
                ElevatedButton(
                  onPressed: () => vm.updateDeviceName(_nameController.text),
                  child: const Text('Simpan Nama'),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),
        Card(
          child: Column(
            children: [
              SwitchListTile(
                title: const Text('Terima file otomatis'),
                subtitle: const Text('Langsung terima kiriman tanpa konfirmasi'),
                value: vm.autoAccept,
                onChanged: vm.setAutoAccept,
              ),
              SwitchListTile(
                title: const Text('Simpan otomatis ke Download/Snabby'),
                subtitle: const Text('Unduh langsung saat kiriman selesai'),
                value: vm.autoDownload,
                onChanged: vm.setAutoDownload,
              ),
            ],
          ),
        ),
        const SizedBox(height: 12),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Alamat Server Manual (Cadangan)',
                  style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16),
                ),
                const SizedBox(height: 4),
                const Text('Contoh: http://192.168.8.101:4888 atau IP Tailscale'),
                const SizedBox(height: 8),
                TextField(
                  controller: _manualUrlController,
                  decoration: const InputDecoration(border: OutlineInputBorder()),
                ),
                const SizedBox(height: 10),
                OutlinedButton(
                  onPressed: () => vm.autoConnect(manualUrl: _manualUrlController.text),
                  child: const Text('Hubungkan Alamat Ini'),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
