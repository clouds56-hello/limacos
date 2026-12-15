import 'dart:math' as math;

import 'package:flutter/widgets.dart';

class World {
  World(Map<String, dynamic> data)
    : name = data['name'],
      terrain = data['terrain'],
      day = data['day'],
      moons = data['moons'],
      colors = [
        for (final hex in data['colors'])
          Color(int.parse('ff' + hex, radix: 16)),
      ];

  final String name, terrain, day;
  final int moons;
  final List<Color> colors;
}

class Planet extends CustomPainter {
  Planet(this.world);
  final World world;

  @override
  void paint(Canvas canvas, Size size) {
    final [light, medium, dark, shine] = world.colors;
    final paint = Paint();
    const stars = Color(0xffc5d1e6);
    const guide = Color(0xff2e405d);
    void disc(Offset at, double r, Color color) {
      canvas.drawCircle(at, r, paint..color = color);
    }

    void loop(Rect bounds, Color color, double width, {bool front = false}) {
      final stroke = Paint()
        ..color = color
        ..strokeWidth = width
        ..style = PaintingStyle.stroke;
      if (front) {
        canvas.drawArc(bounds, 0, math.pi, false, stroke);
      } else {
        canvas.drawOval(bounds, stroke);
      }
    }

    canvas.drawLine(
      const Offset(26, 66),
      const Offset(494, 66),
      paint..color = guide,
    );
    canvas.save();
    canvas.translate(35, 34);
    canvas.rotate(-.5);
    disc(Offset.zero, 8, light);
    loop(const Rect.fromLTRB(-14, -3, 14, 3), shine, 1.6);
    canvas.restore();

    final random = math.Random(47);
    for (var i = 0; i < 39; i++) {
      final at = Offset(
        225 + random.nextDouble() * 275,
        83 + random.nextDouble() * 190,
      );
      disc(at, .55 + random.nextDouble() * .9, i % 3 == 0 ? stars : guide);
    }
    canvas.save();
    canvas.translate(365, 176);
    canvas.rotate(-.31);
    const orbit = Rect.fromLTRB(-134, -57, 134, 57);
    loop(orbit, guide, 1.5);
    for (var i = 0; i < world.moons; i++) {
      final angle = .57 + 2.69 * i;
      disc(
        Offset(134 * math.cos(angle), 57 * math.sin(angle)),
        5 - i * .7,
        shine,
      );
    }

    const ring = Rect.fromLTRB(-115, -24, 115, 24);
    if (world.moons == 3) loop(ring, shine, 7);
    const center = Offset.zero;
    const r = 78.0;
    disc(center, r, light);
    canvas.save();
    canvas.clipPath(
      Path()..addOval(Rect.fromCircle(center: center, radius: r)),
    );
    if (world.moons == 1) {
      for (final point in [
        const Offset(-47, -15),
        const Offset(-29, -33),
        const Offset(28, 32),
        const Offset(53, -18),
        const Offset(-12, 49),
      ]) {
        final radius = point.dx.abs() % 10 + 5;
        disc(point, radius, shine);
        disc(point.translate(1, -2), radius, medium);
      }
    } else {
      for (var i = 0; i < 5; i++) {
        final y = -54.0 + i * 27;
        if (world.moons == 3) {
          canvas.drawRect(
            Rect.fromLTWH(-80, y, 160, i.isEven ? 10 : 5),
            paint..color = i.isEven ? medium : shine,
          );
        } else {
          final band = Path()
            ..moveTo(-80, y + 16)
            ..lineTo(-40, y - 5)
            ..lineTo(-18, y + 4)
            ..lineTo(19, y - 7)
            ..lineTo(80, y + 11)
            ..lineTo(80, y + 32)
            ..lineTo(-80, y + 32)
            ..close();
          canvas.drawPath(
            band,
            paint..color = [shine, medium, light, medium, dark][i],
          );
        }
      }
    }
    final shadow = Path()
      ..moveTo(25, -80)
      ..cubicTo(80, -20, 20, 80, -70, 42)
      ..lineTo(-70, 80)
      ..lineTo(80, 80)
      ..lineTo(80, -80)
      ..close();
    canvas.drawPath(shadow, paint..color = dark);
    canvas.restore();
    if (world.moons == 3) loop(ring, shine, 7, front: true);
    canvas.restore();
  }

  @override
  bool shouldRepaint(Planet oldDelegate) => oldDelegate.world != world;
}
