#pragma once
#include "assets.hpp"
namespace planet {
// Great-circle and concentric profiles use the same sample directions as planetlib.dem.
struct SamplePath {
    static constexpr int bearings = 72;
    Vec center;
    std::array<Vec, bearings> axes{};
    SamplePath(Geo a, Geo b, bool circle) : center(sphere(a)) {
        if (!circle) {
            Vec target = sphere(b);
            axes[0] = (target - center * center.dot(target)).unit();
            return;
        }
        Vec east = Vec{0, 0, 1}.cross(center);
        east = east.length() > 1e-10 ? east.unit() : Vec{1, 0, 0};
        Vec north = center.cross(east);
        for (int i = 0; i < bearings; i++) {
            double t = 2 * PI / bearings * i;
            axes[i] = north * cos(t) + east * sin(t);
        }
    }
    Vec at(double arc, int index) const { return center * cos(arc) + axes[index] * sin(arc); }
};
inline double lengthKm(int k, Geo start, Geo end) {
    return radii[k] * angle(sphere(start), sphere(end)) * DEG;
}
} // namespace planet
