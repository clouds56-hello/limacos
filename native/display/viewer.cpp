// Native Qt window for an ARM64 app. QEMU owns one private pair of pipes.
// Guest pixels use a fixed, bounded raw format. Never forward host X11,
// clipboard, fonts, filesystem handles or a network listener to the guest.
#include "protocol.h"
#include "first-paint.h"
#include <QApplication>
#include <QCloseEvent>
#include <QElapsedTimer>
#include <QFile>
#include <QKeyEvent>
#include <QMouseEvent>
#include <QPainter>
#include <QProcess>
#include <QScreen>
#include <QTimer>
#include <QWheelEvent>
#include <QWidget>
#include <cstdio>
#include <cstring>

class Viewer final : public QWidget {
  const QSize statusSize{460, 202};
  QProcess vm;
  const QString title;
  QTimer refresh, loading;
  QElapsedTimer timer, idle, drawing;
  QByteArray bytes;
  QImage screen;
  QString progress = "Booting ARM64 Linux";
  bool awaiting = true;
  bool quitting = false;
  bool stopped = false;

  void fail(const char *message) {
    if (stopped) return;
    std::fprintf(stderr, "ARM64 viewer: %s\n", message);
    stopped = true;
    QApplication::exit(1);
  }

  void send(uint32_t type, uint32_t code = 0, QPoint p = {}) {
    if ((screen.isNull() && type != REQUEST) || quitting || stopped || vm.state() != QProcess::Running) return;
    InputEvent event{type, 0, 0, code};
    if (type == MOVE || type == PRESS || type == RELEASE) {
      event.x = uint32_t(qBound(0, p.x(), screen.width() - 1));
      event.y = uint32_t(qBound(0, p.y(), screen.height() - 1));
    }
    if (vm.bytesToWrite() > 65536 || vm.write(reinterpret_cast<const char *>(&event), sizeof(event)) != sizeof(event)) {
      fail("input channel stalled");
      return;
    }
    if (type != REQUEST) {
      idle.restart();
      if (!awaiting) refresh.start(0);
    }
  }

  void fit(const QSize &dimensions) {
    const auto center = frameGeometry().center();
    setFixedSize(dimensions);
    const auto area = QWidget::screen()->availableGeometry();
    const auto frame = frameGeometry().size();
    const int left = qMax(area.left(), qMin(center.x() - frame.width() / 2, area.right() - frame.width() + 1));
    const int top = qMax(area.top(), qMin(center.y() - frame.height() / 2, area.bottom() - frame.height() + 1));
    move(left, top);
  }

  void waitForExit() {
    // The X window is gone. Keep the VM alive to collect the actual
    // program status over the independent console channel.
    quitting = true;
    refresh.stop();
    bytes.clear();
    screen = QImage();
    fit(statusSize);
    setWindowTitle("Closing " + title + "  |  ARM64 VM");
    progress = "Window closed. Waiting for the app to exit";
    timer.restart();
    loading.start(50);
    update();
  }

  void receive() {
    if (stopped) return;
    bytes += vm.readAllStandardOutput();
    if (bytes.isEmpty()) return;
    if (quitting || bytes.size() > qsizetype(sizeof(FrameHeader) + MAX_WIDTH * MAX_HEIGHT * 4)) {
      return fail("unexpected frame");
    }
    // The client can discover a destroyed window during input, between
    // requests. Only the fixed, header-only close message is allowed then.
    const FrameHeader closed{WINDOW_CLOSED, 0, 0, 0};
    if (bytes.size() <= qsizetype(sizeof(closed)) &&
        std::memcmp(bytes.constData(), &closed, bytes.size()) == 0) {
      if (bytes.size() == qsizetype(sizeof(closed))) waitForExit();
      return;
    }
    if (!awaiting) return fail("unexpected frame");
    if (bytes.size() < qsizetype(sizeof(FrameHeader))) return;
    FrameHeader head;
    std::memcpy(&head, bytes.constData(), sizeof(head));
    if (head.magic != FRAME_MAGIC || !head.width || !head.height ||
      head.width > MAX_WIDTH || head.height > MAX_HEIGHT || head.bytes != head.width * head.height * 4) {
      return fail("unsupported frame format");
    }
    qsizetype size = sizeof(head) + head.bytes;
    if (bytes.size() < size) return;
    if (bytes.size() != size) return fail("extra frame data");

    // A mapped window can stay blank while its renderer starts. Keep
    // the status visible until the first paint, with a bounded fallback
    // for apps that intentionally show a solid color.
    if (screen.isNull()) {
      if (!drawing.isValid()) drawing.start();
      const char *data = bytes.constData() + sizeof(head);
#ifdef CHROMIUM_DESKTOP
      const bool waiting = drawing.elapsed() < 300000 && !hasWindowControls(head, data);
#else
      const bool waiting = drawing.elapsed() < 30000 && std::memcmp(data, data + 4, head.bytes - 4) == 0;
#endif
      if (waiting) {
        progress = "Waiting for app content";
        bytes.clear();
        awaiting = false;
        // A blank full-size frame still takes nearly 4 MiB over
        // the emulated display channel. Back off during long starts.
        refresh.start(drawing.elapsed() < 5000 ? 160 : 750);
        return;
      }
    }
    const QSize dimensions(int(head.width), int(head.height));
    if (screen.size() != dimensions) {
      screen = QImage(dimensions, QImage::Format_RGB32);
      if (screen.isNull()) return fail("could not allocate image");
      fit(dimensions);
      setWindowTitle(title + "  |  ARM64 VM");
      loading.stop();
      idle.start();
    }
    std::memcpy(screen.bits(), bytes.constData() + sizeof(head), head.bytes);
    auto *pixels = reinterpret_cast<QRgb *>(screen.bits());
    for (uint32_t i = 0; i < head.width * head.height; ++i) pixels[i] |= 0xff000000;
    bytes.clear();
    awaiting = false;
    update();
    refresh.start(isMinimized() ? 500 : idle.elapsed() > 1500 ? 140 : 32);
  }

  static uint32_t button(Qt::MouseButton value) {
    switch (value) {
      case Qt::LeftButton: return 1;
      case Qt::MiddleButton: return 2;
      case Qt::RightButton: return 3;
      default: return 0;
    }
  }

  void key(QKeyEvent *event, uint32_t type) {
    // Linux XKB scan codes. Repeat is handled by the guest X server.
    uint32_t code = event->nativeScanCode();
    if (!event->isAutoRepeat() && code >= 8 && code <= 255) send(type, code);
  }

  void mousePressEvent(QMouseEvent *e) override {
    if (auto value = button(e->button())) send(PRESS, value, e->position().toPoint());
  }
  void mouseReleaseEvent(QMouseEvent *e) override {
    if (auto value = button(e->button())) send(RELEASE, value, e->position().toPoint());
  }
  void mouseMoveEvent(QMouseEvent *e) override { send(MOVE, 0, e->position().toPoint()); }
  void mouseDoubleClickEvent(QMouseEvent *e) override { mousePressEvent(e); }
  void wheelEvent(QWheelEvent *e) override {
    QPoint delta = e->angleDelta();
    if (delta.isNull()) return;
    uint32_t value = delta.y() ? (delta.y() > 0 ? 4 : 5) : (delta.x() > 0 ? 6 : 7);
    send(PRESS, value, e->position().toPoint());
    send(RELEASE, value, e->position().toPoint());
  }
  void keyPressEvent(QKeyEvent *e) override { key(e, KEY_DOWN); }
  void keyReleaseEvent(QKeyEvent *e) override { key(e, KEY_UP); }
  void focusOutEvent(QFocusEvent *) override { send(RESET_INPUT); }
  void closeEvent(QCloseEvent *e) override {
    e->accept();
    stopped = true;
    QApplication::exit(130); // The user discarded the VM, not an app exit.
  }

  void paintEvent(QPaintEvent *) override {
    QPainter canvas(this);
    if (!screen.isNull()) {
      canvas.drawImage(0, 0, screen);
      return;
    }
    canvas.fillRect(rect(), QColor("#141F29"));
    canvas.setPen(QColor("#92DCCF"));
    QFont font = canvas.font();
    font.setPixelSize(12);
    font.setBold(true);
    canvas.setFont(font);
    canvas.drawText(28, 35, "MAC RUNNER     /     ARM64");
    font.setPixelSize(23);
    canvas.setFont(font);
    canvas.setPen(QColor("#F1F5F9"));
    canvas.drawText(26, 78, canvas.fontMetrics().elidedText(title, Qt::ElideRight, width() - 54));
    font.setPixelSize(14);
    font.setBold(false);
    canvas.setFont(font);
    canvas.setPen(QColor("#CBD5E1"));
    canvas.drawText(28, 112, progress + "   " + QString::number(timer.elapsed() / 1000) + " s");
    const QRect track(28, 134, width() - 56, 4);
    canvas.fillRect(track, QColor("#354556"));
    canvas.setClipRect(track);
    int pos = int(timer.elapsed() % 1800) * (track.width() + 96) / 1800;
    canvas.fillRect(track.left() + pos - 96, track.top(), 96, 4, QColor("#92DCCF"));
    canvas.setClipping(false);
    font.setPixelSize(13);
    canvas.setFont(font);
    canvas.setPen(QColor("#A1B3C3"));
    canvas.drawText(28, 174, "Closing this window discards the temporary session.");
  }

public:
  Viewer(const QString &name, const QString &emulator, const QStringList &args) : title(name) {
    setFixedSize(statusSize);
    setMouseTracking(true);
    setFocusPolicy(Qt::StrongFocus);
    setAttribute(Qt::WA_OpaquePaintEvent);
    setWindowTitle("Opening " + title + "  |  ARM64 VM");
    refresh.setSingleShot(true);
    connect(&refresh, &QTimer::timeout, this, [this] {
      if (awaiting || quitting || !bytes.isEmpty()) return;
      awaiting = true;
      send(REQUEST);
    });
    connect(&loading, &QTimer::timeout, this, [this] {
      if (timer.elapsed() > 600000) return fail(quitting ?
        "timed out waiting for the guest to exit" : "timed out waiting for a guest window");
      if (!quitting && !drawing.isValid() && timer.elapsed() % 1000 < 80) {
        QFile file("boot.log");
        if (file.open(QIODevice::ReadOnly)) {
          auto log = file.read(65536);
          if (log.contains("MR1 MACHINE ")) progress = "Waiting for the app window";
          else if (log.contains("MR-DISPLAY linux")) progress = "Starting Darling";
        }
      }
      update();
    });
    timer.start();
    loading.start(50);

    QProcessEnvironment env;
    for (const char *key : {"HOME", "PATH", "LC_ALL", "TZ"}) env.insert(key, qEnvironmentVariable(key));
    if (qEnvironmentVariableIsSet("MAC_RUNNER_QEMU_LIBS"))
      env.insert("LD_LIBRARY_PATH", qEnvironmentVariable("MAC_RUNNER_QEMU_LIBS"));
    vm.setProcessEnvironment(env);
    // QEMU prints the caller's executable path on termination. Only expose
    // the viewer's own error messages and the guest's captured streams.
    vm.setStandardErrorFile(QProcess::nullDevice());
    connect(&vm, &QProcess::readyReadStandardOutput, this, &Viewer::receive);
    connect(&vm, &QProcess::errorOccurred, this, [this](QProcess::ProcessError) { fail("emulator error"); });
    connect(&vm, &QProcess::finished, this, [this](int code, QProcess::ExitStatus status) {
      if (stopped) return;
      if (status != QProcess::NormalExit || code) return fail("emulator exited with an error");
      stopped = true;
      QApplication::exit(0);
    });
    vm.start(emulator, args);
  }

  ~Viewer() override {
    stopped = true;
    if (vm.state() != QProcess::NotRunning) {
      vm.terminate();
      if (!vm.waitForFinished(2000)) {
        vm.kill();
        vm.waitForFinished(5000);
      }
    }
  }
};

int main(int argc, char **argv) {
  if (argc < 3) return 2;
  const auto title = QString::fromUtf8(argv[1]);
  const auto program = QString::fromLocal8Bit(argv[2]);
  QStringList args;
  for (int i = 3; i < argc; ++i) args.append(QString::fromLocal8Bit(argv[i]));
  // QEMU also accepts -display. Do not let Qt consume emulator options.
  int appArgc = 1;
  // The launcher supplies a private working directory as HOME. Avoid Qt's
  // fallback diagnostic containing the host account name on bare X11.
  if (qEnvironmentVariableIsEmpty("XDG_RUNTIME_DIR")) qputenv("XDG_RUNTIME_DIR", qgetenv("HOME"));
  QApplication app(appArgc, argv);
  app.setQuitOnLastWindowClosed(false);
  Viewer viewer(title, program, args);
  viewer.show();
  return app.exec();
}
