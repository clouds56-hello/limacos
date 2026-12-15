// Native renderer for the controlled counter. The guest sends tab-separated
// commands and a "ready" marker per update. Button clicks return an integer ID.
#include <QApplication>
#include <QDir>
#include <QLabel>
#include <QPushButton>
#include <QTest>
#include <QTimer>
#include <QWindow>
#include <iostream>
#include <unordered_map>

namespace {
QWidget *window;
QLabel *valueField;
std::unordered_map<int, QWidget *> views;

void makeWindow(int width, int height) {
    window = new QWidget();
    window->setFixedSize(width, height);
    window->setStyleSheet(
        "QWidget { background: #f5f6fa; color: #191c31; font-family: 'Adwaita Sans'; }"
        "QLabel { background: transparent; font-weight: 600; }"
        "QPushButton { background: white; border: 1px solid #d8dbe6; border-radius: 12px;"
        " font-size: 16px; font-weight: 600; }"
        "QPushButton:hover { background: #eceefa; }"
        "QPushButton:pressed { background: #daddec; }"
        "QPushButton[primary=true] { background: #4f49cb; color: white; border: none; }"
        "QPushButton[primary=true]:pressed { background: #343096; }"
        "QPushButton[step=true] { font-size: 26px; border-radius: 25px; color: #4843bc; }");
}

bool receive() {
    std::string line;
    while (std::getline(std::cin, line)) {
        auto fields = QByteArray::fromStdString(line).split('\t');
        auto command = fields.at(0);
        if (command == "ready")
            return true;
        if (command == "quit")
            return false;
        if (command == "window") {
            makeWindow(fields.at(1).toInt(), fields.at(2).toInt());
        } else if (command == "title") {
            window->setWindowTitle(QString::fromUtf8(fields.at(1)));
        } else if (command == "show") {
            window->show();
        } else if (command == "label") {
            views[fields.at(1).toInt()] = new QLabel(QString::fromUtf8(fields.at(2)));
        } else if (command == "button") {
            auto id = fields.at(1).toInt();
            auto *button = new QPushButton(QString::fromUtf8(fields.at(3)));
            views[id] = button;
            button->setProperty("primary", fields.at(2) == "1");
            button->setProperty("step", button->text().size() == 1);
            QObject::connect(button, &QPushButton::clicked, [id] {
                std::cout << id << std::endl;
                if (!receive())
                    QCoreApplication::quit();
            });
        } else {
            auto *view = views.at(fields.at(1).toInt());
            if (command == "attach") {
                view->setParent(window);
            } else if (command == "frame") {
                int h = fields.at(5).toInt();
                view->setGeometry(fields.at(2).toInt(), window->height() - fields.at(3).toInt() - h,
                                  fields.at(4).toInt(), h);
            } else if (command == "center") {
                static_cast<QLabel *>(view)->setAlignment(Qt::AlignCenter);
            } else if (command == "font") {
                QFont font;
                font.setPixelSize(fields.at(2).toInt());
                font.setWeight(QFont::DemiBold);
                view->setFont(font);
            } else if (command == "text") {
                valueField = static_cast<QLabel *>(view);
                valueField->setText(QString::fromUtf8(fields.at(2)));
            } else {
                qFatal("Unsupported widget command");
            }
        }
    }
    qFatal("Unexpected end of guest requests");
}

void exerciseWindow() {
    if (!window->isVisible() || !valueField || valueField->text() != "00")
        qFatal("Counter failed to initialize");
    auto click = [](int x, int y) {
        QTest::mouseClick(window->windowHandle(), Qt::LeftButton, Qt::NoModifier, QPoint(x, y));
    };
    const auto directory = qEnvironmentVariable("MACHO_SNAPSHOTS");
    const auto save = [&](const char *name) {
        if (!directory.isEmpty() && !window->grab().save(QDir(directory).filePath(name)))
            qFatal("Cannot save the requested snapshot");
    };
    save("start.png");
    click(335, 117);
    click(335, 117);
    if (valueField->text() != "02")
        qFatal("Increment failed");
    save("two.png");
    click(65, 117);
    if (valueField->text() != "01")
        qFatal("Decrement failed");
    click(115, 220);
    if (valueField->text() != "00")
        qFatal("Reset failed");
    click(285, 220);
}

} // namespace

int main(int argc, char **argv) {
    QApplication app(argc, argv);
    if (!receive() || !window)
        return 1;
    if (qEnvironmentVariableIsSet("MACHO_WINDOW_TEST")) {
        QTimer::singleShot(0, exerciseWindow);
        QTimer::singleShot(5000, [] { qFatal("Timed out waiting for the guest to quit"); });
    }
    const auto result = app.exec();
    delete window;
    return result;
}
