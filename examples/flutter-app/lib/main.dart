import 'dart:convert';
import 'dart:io' show exit;

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import 'planet.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  const path = 'assets/worlds.json';
  final manifest = await AssetManifest.loadFromAssetBundle(rootBundle);
  final source = manifest.getAssetVariants(path)!.single.key;
  final data = jsonDecode(await rootBundle.loadString(source)) as List;
  final worlds = [for (final item in data) World(item)];
  runApp(
    Directionality(textDirection: TextDirection.ltr, child: Atlas(worlds)),
  );
}

class Atlas extends StatefulWidget {
  const Atlas(this.worlds, {super.key});

  final List<World> worlds;

  @override
  State<Atlas> createState() => _AtlasState();
}

const paper = Color(0xfff6f5ef);
const ink = Color(0xff11192c);
const muted = Color(0xffacb9d3);
const panel = Color(0xff26334d);

Widget label(
  String text,
  double size, {
  Color color = paper,
  double space = 0,
  bool bold = false,
}) => Text(
  text,
  style: TextStyle(
    fontSize: size,
    height: 1.1,
    letterSpacing: space,
    color: color,
    fontWeight: bold ? FontWeight.w700 : FontWeight.w400,
  ),
);

Widget button(String text, double width, VoidCallback press, {Color? accent}) =>
    GestureDetector(
      onTap: press,
      behavior: HitTestBehavior.opaque,
      child: Container(
        width: width,
        height: 36,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: accent ?? panel,
          borderRadius: BorderRadius.circular(10),
        ),
        child: label(text, 14, color: accent == null ? paper : ink, bold: true),
      ),
    );

class _AtlasState extends State<Atlas> {
  int index = 0;

  void turn(int offset) =>
      setState(() => index = (index + offset) % widget.worlds.length);

  @override
  Widget build(BuildContext context) {
    final world = widget.worlds[index];
    final accent = world.colors.first;
    return ColoredBox(
      color: ink,
      child: Stack(
        children: [
          Positioned.fill(child: CustomPaint(painter: Planet(world))),
          Positioned(
            left: 57,
            top: 27,
            child: label('ORBIT ATLAS', 14, space: 2.2, bold: true),
          ),
          Positioned(
            right: 24,
            top: 16,
            child: button('Quit', 64, () => exit(0)),
          ),
          Positioned(
            left: 28,
            top: 93,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                label(
                  'WORLD  0' + (index + 1).toString(),
                  12,
                  space: 2,
                  color: accent,
                  bold: true,
                ),
                const SizedBox(height: 7),
                label(world.name, 43, bold: true),
                const SizedBox(height: 4),
                label(world.terrain, 17, color: muted),
                const SizedBox(height: 23),
                label(
                  world.day +
                      ' day     /     ' +
                      world.moons.toString() +
                      (world.moons == 1 ? ' moon' : ' moons'),
                  14,
                ),
              ],
            ),
          ),
          Positioned(
            left: 28,
            bottom: 22,
            child: Row(
              children: [
                button('Previous', 104, () => turn(-1)),
                const SizedBox(width: 10),
                button('Next', 94, () => turn(1), accent: accent),
              ],
            ),
          ),
          Positioned(
            right: 32,
            bottom: 37,
            child: Row(
              children: [
                for (var i = 0; i < widget.worlds.length; i++)
                  Container(
                    width: 18,
                    height: 5,
                    margin: const EdgeInsets.only(left: 6),
                    color: i == index ? accent : panel,
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
